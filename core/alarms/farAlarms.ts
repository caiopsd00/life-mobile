import { type AlarmOrder, type AlarmOrderName, type AlarmOrders, type AskedOrder, latestRing } from '../protocol/alarmOrders';
import type { MirrorPhone } from '../protocol/mirrorFormat';
import { alarmOfSource, type AlertJob } from '../model';
import type { Snooze } from './alarmList';
import type { AlarmSpot, PhoneAlarms } from './phoneAlarms';

/** The alarms of the phone, for who is not there: as it last told them, and what was asked of them since. */
type Told = MirrorPhone['alarms'];
const nothing: Told = { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [] };

/** What is known of the agenda besides the alarms. */
type Agenda = {
  /** Whether the agenda, as it is now, still has a ring that waits, for what the next plan of the phone lets go of. */
  keeps?: (ring: Snooze) => boolean;
};
/**
 * How the alarms are once the phone carries these orders out. The phone can tell how they are before it tells what it carried out:
 * an order that is already in what it told changes nothing.
 */
export function afterOrders(told: Told, orders: AlarmOrder[], { keeps = () => true }: Agenda = {}): Told {
  let { heldRings: held, dispensed, dismissals } = told;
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
      if (!ring && (apart || dispensed.some(isAt(source, at)))) break;
      const back = ring?.postponedFrom === to;
      held = held.filter(item => item !== ring);
      if (!back) held = [...held, { ...ring ?? { source, original: at, postponedFrom: at }, at: to }];
      if (back) dispensed = dispensed.filter(item => !isAt(source, to)(item));
      else if (!ring) dispensed = [...dispensed, { source, at }];
      break;
    }
    case 'ringAgain': {
      const [job, at] = order.args;
      const { source, at: own } = JSON.parse(job) as AlertJob;
      if (!held.some(ring => ring.source === source && ring.again)) held = [...held, { source, at, original: own, postponedFrom: own, again: true }];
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
      if (!held.some(ring => ring.source === source && ring.original > asked)) dispensed = dispensed.filter(item => item.source !== source);
      break;
    }
    case 'dispenseAgain': { const [source, at] = order.args; if (!dispensed.some(isAt(source, at)) && keeps({ source, at, original: at })) dispensed = [...dispensed, { source, at }]; break; }
    case 'plan': {
      const stays = ({ source }: AlarmSpot) => !order.args.includes(alarmOfSource(source).entryId);
      held = held.filter(stays);
      dispensed = dispensed.filter(stays);
    }
  }
  // The plan lets go of what the agenda no longer has, and a ring moved from its own time is no longer away from it.
  const gone = orders.some(({ name }) => name === 'plan' || name === 'expect') ? held.filter(ring => !keeps(ring)) : [];
  held = held.filter(ring => !gone.includes(ring));
  dispensed = dispensed.filter(({ source, at }) => !gone.some(ring => ring.source === source && ring.original === at));
  return { heldRings: held, snoozes: held.filter(({ at }) => at > Date.now()), dispensed, dismissals, reactivated: [...new Set(held.flatMap(ring => ring.again ? ring.source : []))] };
}
const isAt = (source: string, at: number) => (ring: AlarmSpot) => ring.source === source && ring.at === at;

/** What the screens do with the alarms, from another device. Each step answers as Android would with what it last told. */
export function farAlarms({ told, waiting, order, ...agenda }: Agenda & {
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
    dismissAlarm: (source, at) => {
      const from = now().heldRings.find(isAt(source, at))?.postponedFrom;
      if (from) moved.set(`${source}@${at}`, from);
      return ask(ahead(at), 'dismissAlarm', [source, at]);
    },
    undoDismissal: (source, at) => {
      const record = now().dismissals.find(isAt(source, at));
      const own = record ? record.how === 'upcoming' && record.original !== at ? record.original : undefined : moved.get(`${source}@${at}`);
      return ask(true, 'undoDismissal', own && ahead(own) ? [source, at, own] : [source, at]);
    },
    moveAlarm: (source, at, to) => ask(ahead(at, to) && at !== to, 'moveAlarm', now().heldRings.some(isAt(source, at)) ? [source, at, to, true] : [source, at, to]),
    ringAgain: (job, at) => ask(ahead(at) && !now().heldRings.some(ring => ring.source === (JSON.parse(job) as AlertJob).source), 'ringAgain', [job, at]),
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
