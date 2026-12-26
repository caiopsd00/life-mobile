import { alarmOfSource, entryAlerts } from '../model';
import type { AlarmOrder } from '../protocol/alarmOrders';
import { moveDays, takeOver } from '../shared/takenOver';
import { answerAlarmOrders, forgetHanded, loadAlarmOrders, loadEntryContext, loadOverview, readHanded } from '../storage';
import type { AlarmSpot, AlarmStatus, PhoneAlarms } from './phoneAlarms';
import { ringAmong } from './plan';
import { restoreSaved, ringOnceMore } from './rings';

/** How late Android itself still rings an alarm it did not have in time. */
const latest = 30 * 60_000;
/** For what rings right away to get to Android still ahead. */
const rightAway = 3000;
/** When to ring what the computer set for this time: right away if it passed on the way, and not at all too long after it. */
const ringFor = (at: number) => Date.now() - at > latest ? undefined : Math.max(at, Date.now() + rightAway);

/** The ring the agenda, as it is now, gives this alarm at this time. */
async function ringInAgenda({ source, at }: AlarmSpot) {
  const { entry } = await loadEntryContext(alarmOfSource(source).entryId);
  const calendar = (await loadOverview()).calendars.find(({ id }) => id === entry?.calendarId);
  return entry && entryAlerts(entry, calendar).alarm ? ringAmong([entry], source, at)?.ring : undefined;
}

/** Does one thing the computer asked, and tells whether it is so in the end: it may have been done just before the Life closed. */
async function carryOut(native: PhoneAlarms, order: AlarmOrder): Promise<boolean> {
  switch (order.name) {
    case 'dismissAlarm': {
      const [source, at] = order.args;
      const same = (ring: AlarmSpot) => ring.source === source && ring.at === at;
      // One Android does not have rings no more if it is still ahead: the agenda alone skips it.
      return await native.dismissAlarm(source, at) || (at > Date.now() ? !native.heldRings().some(same) : native.dismissals().some(same));
    }
    case 'undoDismissal': {
      const [source, at, own] = order.args;
      if (await native.undoDismissal(source, at)) return true;
      // One this phone never turned off comes back with the plan, at its own time.
      const when = ringFor(at);
      return own === undefined ? at > Date.now() : when !== undefined && native.moveAlarm(source, own, when);
    }
    case 'moveAlarm': {
      const [source, at, to] = order.args;
      const when = ringFor(to);
      if (when !== undefined && await native.moveAlarm(source, at, when)) return true;
      const waiting = native.heldRings().filter(ring => ring.source === source);
      // Nothing was left to move if the agenda no longer has it.
      return waiting.some(ring => ring.at === to) || !waiting.some(ring => ring.at === at) && !await ringInAgenda({ source, at });
    }
    case 'ringAgain': {
      const [job, at] = order.args;
      const { source } = JSON.parse(job) as AlarmSpot;
      const when = ringFor(at);
      return when !== undefined && await native.ringAgain(job, when) || native.reactivated().includes(source);
    }
    case 'dispenseAgain': {
      const [source, at] = order.args;
      return await native.dispenseAgain(source, at) || native.dispensed().some(ring => ring.source === source && ring.at === at);
    }
    case 'cancelSnooze': {
      const [source, at] = order.args;
      if (at <= Date.now()) return false;
      await native.cancelSnooze(source);
      return true;
    }
    case 'restoreSaved': await restoreSaved(native, ...order.args); return true;
    default: return false;
  }
}

/**
 * Rings now what the computer set for a time that passed on the way, unless the user already turned that alarm off since. Tells
 * whether nothing was lost.
 */
async function ringLate(native: PhoneAlarms, { source, at }: AlarmSpot, asked: number) {
  if (at > Date.now() || native.heldRings().some(ring => ring.source === source && ring.original === at)
    || native.dismissals().some(ring => ring.source === source && (ring.original === at || ring.dismissedAt > asked))) return true;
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
  const answers: { id: number; done: boolean }[] = [];
  const planned: Extract<AlarmOrder, { name: 'plan' | 'expect' }>[] = [];
  let left = await loadAlarmOrders(true);
  const answer = (order: AlarmOrder, done: boolean) => { answers.push({ id: order.id, done }); left = left.filter(other => other !== order); };
  let changed = false;
  while (left.length) {
    const [order] = left;
    if (order.name === 'plan' || order.name === 'expect') { planned.push(order); left = left.slice(1); changed = true; continue; }
    if (changed) {
      // The plan would take with it what was turned off as its alarm left the agenda, and then it could not be brought back.
      const waiting = left;
      for (const [index, off] of waiting.entries()) {
        if (off.name === 'dismissAlarm' && !waiting.slice(0, index).some(other => sourceOf(other) === off.args[0])
          && await native.dismissAlarm(...off.args).catch(() => false)) answer(off, true);
      }
      // What was asked speaks of the rings Android had after the change before it.
      await sendPlan();
      changed = false;
      continue;
    }
    answer(order, await carryOut(native, order).catch(() => false));
  }
  if (answers.length) await answerAlarmOrders(answers);
  const status = await sendPlan();
  const plans: typeof answers = [];
  for (const { id, at, args } of planned) {
    let done = true;
    for (const ring of args) if (!await ringLate(native, ring, at).catch(() => false)) done = false;
    plans.push({ id, done });
  }
  if (plans.length) await answerAlarmOrders(plans);
  if (handed.length) await forgetHanded(handed.at(-1)!.rowid);
  return status;
}
