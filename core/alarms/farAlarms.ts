import type { AlarmOrder, AlarmOrderName, AlarmOrders } from '../protocol/alarmOrders';
import type { MirrorPhone } from '../protocol/mirrorFormat';
import type { AlertJob } from '../model';
import type { Snooze } from './alarmList';
import type { AlarmSpot, PhoneAlarms } from './phoneAlarms';

/** The alarms of the phone, for who is not there: as it last told them, and what was asked of them since. */
type Told = MirrorPhone['alarms'];
const nothing: Told = { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [] };

/**
 * How the alarms are once the phone carries these orders out. `keeps`: whether the agenda, as it is now, still has a ring that
 * waits, for what the next plan of the phone lets go of.
 */
export function afterOrders(told: Told, orders: AlarmOrder[], keeps: (ring: Snooze) => boolean = () => true): Told {
  let { heldRings: held, dispensed, dismissals } = told;
  /** The rings these same orders turned off, for the ones that come back. */
  const off = new Map<string, Snooze>();
  for (const { at: asked, ...order } of orders) switch (order.name) {
    case 'dismissAlarm': {
      const [source, at] = order.args;
      const ring = held.find(isAt(source, at));
      if (ring) off.set(`${source}@${at}`, ring);
      held = held.filter(item => !isAt(source, at)(item));
      dismissals = [{ source, at, original: ring?.original ?? at, dismissedAt: asked, how: ring && ring.postponedFrom === undefined ? 'snooze' : 'upcoming' }, ...dismissals];
      break;
    }
    case 'undoDismissal': {
      const [source, at] = order.args;
      const record = dismissals.find(isAt(source, at));
      dismissals = dismissals.filter(item => item !== record);
      const ring = off.get(`${source}@${at}`) ?? (record && record.how === 'snooze' ? { source, at, original: record.original }
        : record && record.original !== at ? { source, at, original: record.original, postponedFrom: record.original } : undefined);
      if (ring) held = [...held, ring];
      break;
    }
    case 'moveAlarm': {
      const [source, at, to] = order.args;
      const ring = held.find(isAt(source, at));
      // Moved or turned off before, it is not at its own time to be taken anywhere.
      if (!ring && dispensed.some(isAt(source, at))) break;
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
      held = [...held, { source, at, original: own, postponedFrom: own, again: true }];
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
    case 'dispenseAgain': { const [source, at] = order.args; if (keeps({ source, at, original: at })) dispensed = [...dispensed, { source, at }]; }
  }
  // The plan lets go of what the agenda no longer has, and a ring moved from its own time is no longer away from it.
  const gone = orders.some(({ name }) => name === 'plan' || name === 'expect') ? held.filter(ring => !keeps(ring)) : [];
  held = held.filter(ring => !gone.includes(ring));
  dispensed = dispensed.filter(({ source, at }) => !gone.some(ring => ring.source === source && ring.original === at));
  return { heldRings: held, snoozes: held.filter(({ at }) => at > Date.now()), dispensed, dismissals, reactivated: [...new Set(held.flatMap(ring => ring.again ? ring.source : []))] };
}
const isAt = (source: string, at: number) => (ring: AlarmSpot) => ring.source === source && ring.at === at;

/** What the screens do with the alarms, from another device. Each step answers as Android would with what it last told. */
export function farAlarms({ told, waiting, order, keeps }: {
  told: () => Told | undefined; waiting: () => AlarmOrder[]; keeps?: (ring: Snooze) => boolean;
  order: <Name extends AlarmOrderName>(name: Name, args: AlarmOrders[Name]) => Promise<unknown>;
}) {
  const now = () => afterOrders(told() ?? nothing, waiting(), keeps);
  const ask = async <Name extends AlarmOrderName>(possible: boolean, name: Name, args: AlarmOrders[Name]) => { if (possible) await order(name, args); return possible; };
  const ahead = (...times: number[]) => times.every(at => at > Date.now());
  return {
    snoozes: () => now().snoozes, heldRings: () => now().heldRings, dispensed: () => now().dispensed, dismissals: () => now().dismissals, reactivated: () => now().reactivated,
    dismissAlarm: (source, at) => ask(ahead(at), 'dismissAlarm', [source, at]),
    undoDismissal: (source, at) => {
      const own = now().dismissals.find(isAt(source, at));
      return ask(true, 'undoDismissal', own && own.how === 'upcoming' && own.original !== at && ahead(own.original) ? [source, at, own.original] : [source, at]);
    },
    moveAlarm: (source, at, to) => ask(ahead(at, to) && at !== to, 'moveAlarm', [source, at, to]),
    ringAgain: (job, at) => ask(ahead(at) && !now().heldRings.some(ring => ring.source === (JSON.parse(job) as AlertJob).source), 'ringAgain', [job, at]),
    cancelSnooze: source => {
      const times = now().snoozes.flatMap(ring => ring.source === source ? ring.at : []);
      return ask(times.length > 0, 'cancelSnooze', [source, Math.min(...times)]);
    },
    dispenseAgain: (source, at) => ask(ahead(at), 'dispenseAgain', [source, at]),
    restoreDispensed: async source => { await order('restoreSaved', [source]); },
    askForPlan: () => order('plan', []),
  } satisfies Partial<PhoneAlarms>;
}
