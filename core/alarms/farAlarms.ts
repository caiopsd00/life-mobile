import { type AlarmOrder, type AlarmOrderName, type AlarmOrders, type AskedOrder, latestRing } from '../protocol/alarmOrders';
import type { MirrorPhone } from '../protocol/mirrorFormat';
import { DateTime } from 'luxon';
import { alarmOfSource, alarmPauseWindow, type AlertJob, alertZone, type Entry, eventAlarms, isAlarmPaused } from '../model';
import type { Snooze } from './alarmList';
import { ofPanel } from './panelAlarms';
import type { AlarmSpot, PhoneAlarms } from './phoneAlarms';

/** The alarms of the phone, for who is not there: as it last told them, and what was asked of them since. */
type Told = MirrorPhone['alarms'];
const nothing: Told = { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [] };

/** What is known of the agenda besides the alarms. */
type Agenda = {
  /** The alarm a ring that waits is of in the agenda as it is now, as the next plan of the phone calls it; nothing for one it lets go of. */
  nameOf?: (ring: Snooze) => string | undefined;
  /** Whether the alarm is in a pause at this time, when Android takes no ring. */
  silent?: (source: string, at: number) => boolean;
};
/**
 * How the alarms are once the phone carries these orders out. The phone can tell how they are before it tells what it carried out:
 * an order that is already in what it told changes nothing.
 */
export function afterOrders(told: Told, orders: AlarmOrder[], { nameOf = ring => ring.source }: Agenda = {}): Told {
  const plans = orders.some(({ name }) => name === 'plan' || name === 'expect');
  /** With the change of the agenda, a ring can be of a day kept apart, or of who the series goes on in: an order speaks of it by either name. */
  const named = (ring: Snooze) => plans && nameOf(ring) || ring.source;
  const isAt = (source: string, at: number) => (ring: AlarmSpot & { original?: number; again?: boolean }) =>
    ring.at === at && (ring.source === source || ring.source === named({ source, at, original: ring.original ?? at, again: ring.again }));
  const renamed = <Ring extends AlarmSpot>(ring: Ring, original: number, again?: boolean) => ({ ...ring, source: named({ source: ring.source, at: ring.at, original, again }) });
  // One that rings now keeps its name until it snoozes.
  let held = told.heldRings.map(ring => ring.at > Date.now() ? renamed(ring, ring.original, ring.again) : ring);
  let dispensed = told.dispensed.map(ring => renamed(ring, ring.at));
  let dismissals = told.dismissals.map(ring => renamed(ring, ring.original, true));
  /** Whether that ring already sounded, or was turned off, after this was asked: it is over. */
  const over = (source: string, original: number, asked: number) => dismissals.some(item => item.original === original && item.dismissedAt > asked && isAt(source, item.at)(item));
  /** The rings these same orders turned off, for the ones that come back. */
  const off = new Map<string, Snooze>();
  for (const { at: asked, ...order } of orders) switch (order.name) {
    case 'dismissAlarm': {
      const [source, at] = order.args;
      const ring = held.find(isAt(source, at));
      if (!ring && dismissals.some(item => isAt(source, at)(item) && item.dismissedAt >= asked)) break;
      if (ring) off.set(`${source}@${at}`, ring);
      held = held.filter(item => !isAt(source, at)(item));
      dismissals = [{ source, at, original: ring?.original ?? at, dismissedAt: asked, how: ring && ring.postponedFrom === undefined ? 'snooze' : 'upcoming' }, ...dismissals];
      break;
    }
    case 'undoDismissal': {
      const [source, at, own] = order.args;
      const record = dismissals.find(isAt(source, at));
      dismissals = dismissals.filter(item => item !== record);
      // By then Android no longer rings it.
      if (at < Date.now() - latestRing) break;
      const from = record?.original ?? own;
      const ring = off.get(`${source}@${at}`) ?? (record?.how === 'snooze' ? { source, at, original: record.original }
        : from !== undefined && from !== at ? { source, at, original: from, postponedFrom: from } : undefined);
      if (ring && !held.some(isAt(source, at))) held = [...held, ring];
      const away = ring?.postponedFrom;
      if (away && away > Date.now() && !dispensed.some(isAt(source, away))) dispensed = [...dispensed, { source, at: away }];
      break;
    }
    case 'moveAlarm': {
      const [source, at, to, apart] = order.args;
      const ring = held.find(isAt(source, at));
      // Moved or turned off before, it is not there to be taken anywhere.
      if (!ring && (apart || dispensed.some(isAt(source, at)) || over(source, at, asked))) break;
      const back = ring?.postponedFrom === to;
      held = held.filter(item => item !== ring);
      const own = renamed({ source, at }, at);
      if (!back) held = [...held, { ...ring ?? { ...own, original: at, postponedFrom: at }, at: to }];
      if (back) dispensed = dispensed.filter(item => !isAt(source, to)(item));
      else if (!ring) dispensed = [...dispensed, own];
      break;
    }
    case 'ringAgain': {
      const [job, at] = order.args;
      const { source, at: own } = JSON.parse(job) as AlertJob;
      if (!over(source, own, asked) && !held.some(ring => ring.source === source && ring.again)) held = [...held, { source, at, original: own, postponedFrom: own, again: true }];
      break;
    }
    case 'cancelSnooze': {
      const [source] = order.args;
      // One that was moved goes back to its own time.
      const own = held.flatMap(ring => ring.source === source && ring.postponedFrom ? ring.postponedFrom : []);
      dispensed = dispensed.filter(item => item.source !== source || !own.includes(item.at));
      held = held.filter(item => item.source !== source);
      break;
    }
    case 'restoreSaved': {
      const [source] = order.args;
      // What was turned off on the phone after this was asked stays so.
      const since = (at: number) => dismissals.some(item => item.source === source && item.original === at && item.dismissedAt > asked);
      if (!held.some(ring => ring.source === source && ring.original > asked)) dispensed = dispensed.filter(item => item.source !== source || since(item.at));
      break;
    }
    case 'dispenseAgain': { const [source, at] = order.args; if (!dispensed.some(isAt(source, at)) && nameOf({ source, at, original: at })) dispensed = [...dispensed, { source, at }]; break; }
    case 'plan': {
      const stays = ({ source }: AlarmSpot) => !order.args.includes(alarmOfSource(source).entryId);
      held = held.filter(stays);
      dispensed = dispensed.filter(stays);
    }
  }
  // The plan lets go of what the agenda no longer has, and a ring moved from its own time is no longer away from it.
  const gone = plans ? held.filter(ring => !nameOf(ring)) : [];
  held = held.filter(ring => !gone.includes(ring));
  dispensed = dispensed.filter(({ source, at }) => !gone.some(ring => ring.source === source && ring.original === at));
  return { ...told, heldRings: held, snoozes: held.filter(({ at }) => at > Date.now()), dispensed, dismissals, reactivated: [...new Set(held.flatMap(ring => ring.again ? ring.source : []))] };
}
/** For `silent`, from the commitments at hand. */
export function silentAt(entries: Entry[], source: string, at: number) {
  const { entryId, alarmId } = alarmOfSource(source);
  const entry = entries.find(({ id }) => id === entryId);
  const alarm = entry && eventAlarms(entry).find(({ id }) => id === alarmId);
  return !!alarm && isAlarmPaused(alarmPauseWindow(alarm, alertZone(entry, DateTime.local())), at);
}

const isAt = (source: string, at: number) => (ring: AlarmSpot) => ring.source === source && ring.at === at;

/** What the screens do with the alarms, from another device. Each step answers as Android would with what it last told. */
export function farAlarms({ told, waiting, order, silent = () => false, ...agenda }: Agenda & {
  told: () => Told | undefined; waiting: () => AlarmOrder[];
  order: <Name extends AlarmOrderName>(name: Name, args: AlarmOrders[Name]) => Promise<unknown>;
}) {
  let gathered: AlarmOrder[] | undefined;
  const now = () => afterOrders(told() ?? nothing, [...waiting(), ...gathered ?? []], agenda);
  const leave = async <Name extends AlarmOrderName>(name: Name, args: AlarmOrders[Name]) => {
    if (gathered) gathered.push({ id: 0, at: Date.now(), name, args } as AlarmOrder); else await order(name, args);
  };
  const ask = async <Name extends AlarmOrderName>(possible: boolean, name: Name, args: AlarmOrders[Name]) => { if (possible) await leave(name, args); return possible; };
  const ahead = (...times: number[]) => times.every(at => at > Date.now());
  /** The own times of the moved rings turned off here: the phone can hear of it all at once, and then it never had them so. */
  const moved = new Map<string, number>();
  return {
    snoozes: () => now().snoozes, heldRings: () => now().heldRings, dispensed: () => now().dispensed, dismissals: () => now().dismissals, reactivated: () => now().reactivated,
    // An older app on the phone says nothing of it. What a change made here ends is no longer kept.
    quiet: () => {
      const { quiet, heldRings } = now();
      if (!quiet || quiet.until && !ahead(quiet.until)) return null;
      return { ...quiet, kept: quiet.kept.filter(({ source, at }) => ofPanel(source) || heldRings.some(isAt(source, at))) };
    },
    dismissAlarm: (source, at) => {
      const ring = now().heldRings.find(isAt(source, at));
      if (ring?.postponedFrom) moved.set(`${source}@${at}`, ring.postponedFrom);
      return ask(ahead(at), 'dismissAlarm', ring && !ring.postponedFrom ? [source, at, ring.original] : [source, at]);
    },
    undoDismissal: (source, at) => {
      const record = now().dismissals.find(isAt(source, at));
      const own = record ? record.how === 'upcoming' && record.original !== at ? record.original : undefined : moved.get(`${source}@${at}`);
      return ask(true, 'undoDismissal', own && ahead(own) ? [source, at, own] : [source, at]);
    },
    moveAlarm: (source, at, to) => ask(ahead(at, to) && at !== to && !silent(source, to), 'moveAlarm', now().heldRings.some(isAt(source, at)) ? [source, at, to, true] : [source, at, to]),
    ringAgain: (job, at) => {
      const { source } = JSON.parse(job) as AlertJob;
      return ask(ahead(at) && !silent(source, at) && !now().heldRings.some(ring => ring.source === source), 'ringAgain', [job, at]);
    },
    cancelSnooze: source => {
      const times = now().snoozes.flatMap(ring => ring.source === source ? ring.at : []);
      return ask(times.length > 0, 'cancelSnooze', [source, Math.min(...times)]);
    },
    dispenseAgain: (source, at) => ask(ahead(at), 'dispenseAgain', [source, at]),
    restoreDispensed: async source => { await leave('restoreSaved', [source]); },
    askForPlan: () => leave('plan', []),
    gather: async job => {
      const own: AlarmOrder[] = gathered = [];
      // Nothing in it waits for the network: no other tap gets in between.
      try { await job(); } finally { gathered = undefined; }
      return own.map(({ name, args }) => ({ name, args }) as AskedOrder);
    },
  } satisfies Partial<PhoneAlarms>;
}
