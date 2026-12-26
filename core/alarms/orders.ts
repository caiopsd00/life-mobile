import { DateTime } from 'luxon';
import { entryAlerts } from '../model';
import { type AlarmOrder, latestRing } from '../protocol/alarmOrders';
import { moveDays, takeOver } from '../shared/takenOver';
import { answerAlarmOrders, forgetHanded, loadAlarmEntries, loadAlarmOrders, loadOverview, readHanded } from '../storage';
import type { AlarmSpot, AlarmStatus, PhoneAlarms } from './phoneAlarms';
import { ringAmong } from './plan';
import { restoreSaved, ringOnceMore } from './rings';

/** For what rings right away to get to Android still ahead. */
const rightAway = 3000;
/** When to ring what the computer set for this time: right away if it passed on the way, and not at all too long after it. */
const ringFor = (at: number) => Date.now() - at > latestRing ? undefined : Math.max(at, Date.now() + rightAway);

/** With more to do to the same alarm, it waits a little longer: what comes next can take it elsewhere, or turn it off. */
const untilNext = 60_000;
const sameRing = (a: AlarmSpot) => (b: AlarmSpot) => a.source === b.source && a.at === b.at;

/** What one round of orders knows besides the orders themselves. */
function roundOf(native: PhoneAlarms, all: AlarmOrder[]) {
  /** By the time an order gave it, when a ring really waits, for the next orders to find it. */
  const places = new Map<string, number>();
  const placeOf = ({ source, at }: AlarmSpot) => places.get(`${source}@${at}`) ?? at;
  /** The rings that wait for `untilNext`. */
  const onHold: AlarmSpot[] = [];
  let entries: ReturnType<typeof readEntries> | undefined;
  async function readEntries() {
    const overview = await loadOverview();
    const calendars = new Map(overview.calendars.map(calendar => [calendar.id, calendar]));
    return (await loadAlarmEntries(overview, true, DateTime.local())).filter(entry => entryAlerts(entry, calendars.get(entry.calendarId ?? '')).alarm);
  }
  /** The ring the agenda, as it is now, gives this alarm at this time: also of who took it over, as a day kept apart from its series. */
  const ringInAgenda = async ({ source, at }: AlarmSpot) => ringAmong(await (entries ??= readEntries()), source, at)?.ring;
  return {
    placeOf, ringInAgenda,
    /** Does something to a ring where it really is, by the name it was asked with or by the one the plan gave it since. */
    async onRing(asked: AlarmSpot, act: (source: string, at: number) => Promise<boolean>) {
      const at = placeOf(asked);
      if (await act(asked.source, at)) return true;
      const names = [];
      for (const ring of [...native.heldRings(), ...native.dismissals()].filter(item => item.at === at)) {
        if ((await ringInAgenda({ source: asked.source, at: ring.original }))?.source === ring.source) names.push(ring.source);
      }
      const name = names[0] ?? (await ringInAgenda({ source: asked.source, at }))?.source;
      return name !== undefined && name !== asked.source && act(name, at);
    },
    /**
     * Makes a ring wait for the time that was asked, right away if it passed on the way; too long after it, the ring stays where it is
     * (`from`), and what comes next finds it there. `more`: there is more to do to this alarm.
     */
    async place({ source, at }: AlarmSpot, more: boolean, act: (when: number) => Promise<boolean>, from?: number) {
      const when = ringFor(at);
      if (when === undefined) {
        if (from !== undefined) places.set(`${source}@${at}`, from);
        return false;
      }
      const waits = more && when !== at ? Date.now() + untilNext : when;
      if (!await act(waits)) return false;
      if (waits !== at) places.set(`${source}@${at}`, waits);
      if (waits !== when) onHold.push({ source, at: waits });
      return true;
    },
    /** Nothing more is coming for the rings on hold: the ones still there ring. */
    async release() {
      for (const ring of onHold.splice(0)) {
        const now = native.heldRings().find(sameRing(ring)) ?? native.heldRings().find(({ at }) => at === ring.at);
        if (now) await native.moveAlarm(now.source, ring.at, Date.now() + rightAway).catch(() => false);
      }
    },
    /** What the user turned off on the phone itself, and not what an order did, by when. */
    byHand: native.dismissals().filter(ring => !all.some(({ name, args }) => name === 'dismissAlarm' && args[0] === ring.source && (args[1] === ring.at || args[1] === ring.original))),
  };
}
type Round = ReturnType<typeof roundOf>;

/** Does one thing the computer asked, and tells whether it is so in the end: it may have been done just before the Life closed. */
async function carryOut(native: PhoneAlarms, order: AlarmOrder, { onRing, place, placeOf, ringInAgenda, byHand }: Round, more: boolean, offAgain: AlarmSpot[]): Promise<boolean> {
  switch (order.name) {
    case 'dismissAlarm': {
      const [source, asked, original] = order.args;
      if (await onRing({ source, at: asked }, native.dismissAlarm)) return true;
      const at = placeOf({ source, at: asked });
      if (at <= Date.now()) return native.dismissals().some(sameRing({ source, at }));
      // Another alarm that rang meanwhile brought this snooze along, and it returns at another time.
      const joined = original === undefined ? undefined : native.heldRings().find(ring => ring.source === source && ring.original === original && ring.postponedFrom === undefined && ring.at > Date.now());
      if (joined) return native.dismissAlarm(source, joined.at);
      // One Android does not have rings no more if it is still ahead: the agenda alone skips it.
      return !native.heldRings().some(sameRing({ source, at }));
    }
    case 'undoDismissal': {
      const [source, at, own] = order.args;
      if (await onRing({ source, at }, native.undoDismissal)) return true;
      // One this phone never turned off comes back with the plan, at its own time.
      if (own === undefined) return at > Date.now();
      return place({ source, at }, more, when => onRing({ source, at: own }, (name, from) => native.moveAlarm(name, from, when)), own);
    }
    case 'moveAlarm': {
      const [source, asked, to] = order.args;
      const at = placeOf({ source, at: asked });
      if (await place({ source, at: to }, more, when => onRing({ source, at: asked }, (name, from) => native.moveAlarm(name, from, when)), at)) return true;
      const waiting = native.heldRings().filter(ring => ring.source === source);
      // Nothing was left to move if the agenda no longer has it.
      return waiting.some(ring => ring.at === to) || !waiting.some(ring => ring.at === at || ring.original === at) && !await ringInAgenda({ source, at });
    }
    case 'ringAgain': {
      const [job, at] = order.args;
      const { source } = JSON.parse(job) as AlarmSpot;
      return await place({ source, at }, more, when => native.ringAgain(job, when)) || native.reactivated().includes(source);
    }
    case 'dispenseAgain': {
      const [source, at] = order.args;
      return await onRing({ source, at }, native.dispenseAgain) || native.dispensed().some(sameRing({ source, at }));
    }
    case 'cancelSnooze': {
      const [source, at] = order.args;
      if (placeOf({ source, at }) <= Date.now()) return false;
      await native.cancelSnooze(source);
      return true;
    }
    case 'restoreSaved': {
      const [source] = order.args;
      // What the user turned off after the change is not of the change: once the plan brings it back, it goes off again.
      offAgain.push(...byHand.flatMap(ring => ring.source === source && ring.dismissedAt > order.at && ring.original > Date.now() ? { source, at: ring.original } : []));
      await restoreSaved(native, source);
      return true;
    }
    default: return false;
  }
}

/**
 * Rings now what the computer set for a time that passed on the way, unless the user already turned that alarm off since. Tells
 * whether nothing was lost.
 */
async function ringLate(native: PhoneAlarms, { source, at }: AlarmSpot, asked: number, { ringInAgenda }: Round) {
  if (at > Date.now() || native.dismissals().some(ring => ring.source === source && ring.dismissedAt > asked)) return true;
  // One that rings, or just rang, keeps the name it had: it can be of a day the change kept apart, or of who the series went on in.
  for (const ring of [...native.heldRings(), ...native.dismissals()]) {
    if (ring.original === at && (ring.source === source || (await ringInAgenda({ source: ring.source, at }))?.source === source)) return true;
  }
  const ring = await ringInAgenda({ source, at });
  const when = ringFor(at);
  return !ring || when !== undefined && await ringOnceMore(native, ring, when);
}

/** The alarm an order speaks of. */
function sourceOf(order: AlarmOrder) {
  if (order.name === 'plan' || order.name === 'expect') return;
  return order.name === 'ringAgain' ? (JSON.parse(order.args[0]) as AlarmSpot).source : order.args[0];
}

/**
 * Does what the server left for the alarms, in order, and sends the plan of the agenda as it is now. Something that cannot be done
 * never holds the plan back; without the plan, what depends on it waits for the next one.
 */
export async function carryOutOrders(native: PhoneAlarms, sendPlan: () => Promise<AlarmStatus>) {
  const handed = await readHanded();
  for (const { id, former } of handed) if (former) takeOver(id, [former]); else moveDays(id);
  const all = await loadAlarmOrders();
  let left = all.filter(order => order.done === undefined);
  const round = roundOf(native, all);
  const planned: Extract<AlarmOrder, { name: 'plan' | 'expect' }>[] = [];
  let answers: { id: number; done: boolean }[] = [];
  const answer = (order: AlarmOrder, done: boolean) => { answers.push({ id: order.id, done }); left = left.filter(other => other !== order); };
  const moreFor = (order: AlarmOrder) => left.some(other => other !== order && sourceOf(other) === sourceOf(order));
  /** What the user turned off by hand after what was asked, for the next plan. */
  let offAgain: AlarmSpot[] = [];
  /** The plan takes long, and the Life can close in it: what was already done is not done again. */
  const plan = async () => {
    if (answers.length) await answerAlarmOrders(answers);
    answers = [];
    const status = await sendPlan();
    for (const { source, at } of offAgain) await round.onRing({ source, at }, native.dispenseAgain).catch(() => false);
    offAgain = [];
    return status;
  };
  const carry = (order: AlarmOrder) => carryOut(native, order, round, moreFor(order), offAgain).catch(() => false);
  let [changed, sent] = [false, false];
  while (left.length) {
    const [order] = left;
    if (order.name === 'plan' || order.name === 'expect') { planned.push(order); left = left.slice(1); changed = true; continue; }
    // This one asks nothing of the plan, unless a ring of the alarm waits, which the change before it can have ended.
    const apart = order.name === 'restoreSaved' && !native.heldRings().some(ring => ring.source === order.args[0]);
    if (changed && !apart) {
      // What was turned off or moved before its record changed is known to Android by the name it had: the plan would take it to
      // another one, or let go of what left the agenda, which then could not be brought back.
      for (const early of left) {
        if ((early.name === 'dismissAlarm' || early.name === 'moveAlarm') && !left.slice(0, left.indexOf(early)).some(other => sourceOf(other) === sourceOf(early))) {
          const [source, asked] = early.args;
          const at = round.placeOf({ source, at: asked });
          const done = early.name === 'dismissAlarm' ? native.dismissAlarm(source, at)
            : round.place({ source, at: early.args[2] }, moreFor(early), when => native.moveAlarm(source, at, when));
          if (await done.catch(() => false)) answer(early, true);
        }
      }
      // What was asked speaks of the rings Android had after the change before it.
      await plan();
      [changed, sent] = [false, true];
      continue;
    }
    let done = await carry(order);
    // A phone that never had a plan has no ring to move or turn off yet.
    if (!done && !sent && (order.name === 'moveAlarm' || order.name === 'undoDismissal' || order.name === 'dispenseAgain')) {
      await plan();
      sent = true;
      done = await carry(order);
    }
    answer(order, done);
  }
  await round.release();
  const status = await plan();
  const plans: typeof answers = [];
  for (const { id, at, name, args } of planned) {
    let done = true;
    for (const ring of name === 'expect' ? args : []) if (!await ringLate(native, ring, at, round).catch(() => false)) done = false;
    plans.push({ id, done });
  }
  if (plans.length) await answerAlarmOrders(plans);
  if (handed.length) await forgetHanded(handed.at(-1)!.rowid);
  return status;
}
