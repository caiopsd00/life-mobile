import { alarmOfSource, alarmSource, eventAlarms, quickSource, type AlertJob, type Entry } from '../model';
import { device } from '../device';
import { keepAlarmEntries, loadEntryContext } from '../storage';
import type { AlarmStatus } from './phoneAlarms';
import { changedAlarms } from './alarmEdits';
import { snoozesBySource, type Snooze } from './alarmList';
import { carryOutOrders } from './orders';
import { sendPlan } from './plan';
import { restoreSaved, ringOnceMore } from './rings';

// The rings that wait, and the dismissed ones, which "Desativados" still names and "Desfazer" brings back.
keepAlarmEntries(() => {
  try { return [...new Set([...device.alarms?.heldRings() ?? [], ...device.alarms?.dismissals() ?? []].map(({ source }) => alarmOfSource(source).entryId))]; } catch { return []; }
});

/** The snooze or postponed ring an alarm waits for. */
export function pendingSnooze(source: string) {
  try { return snoozesBySource((device.alarms?.snoozes() ?? []).filter(item => item.at > Date.now())).get(source); } catch { return undefined; }
}

/** The rings Android holds apart from the plan: in a snooze, moved, in the queue or ringing now. */
export function heldRings(): Snooze[] {
  try { return device.alarms?.heldRings() ?? []; } catch { return []; }
}

/** Whether the user already dismissed this ring before its time. */
export function wasDispensed(source: string, at: number) {
  try { return !!device.alarms?.dispensed().some(item => item.source === source && item.at === at); } catch { return false; }
}

/** Saving an alarm switches it on: a ring dismissed before counts again. */
export async function restoreSavedAlarm(source: string) {
  if (device.alarms) await restoreSaved(device.alarms, source);
}

/** The same for the alarms an edit changed, in the records it reached. */
export async function restoreSavedAlarms(before: Entry, after?: Entry, ids: Iterable<string> = [before.id]) {
  if (after) for (const id of new Set(ids)) for (const alarm of changedAlarms(before, after)) await restoreSavedAlarm(alarmSource({ ...after, id }, alarm));
}

/** Rings an alarm once more today. */
export const ringAgainToday = async (job: AlertJob, at: number) => !!device.alarms && ringOnceMore(device.alarms, job, at);

let queue = Promise.resolve<AlarmStatus | null>(null);
/** Sends the alarms the plan of what the agenda has now, along with what the computer asked of them. Nothing where there are no alarms. */
export function configureAlerts(): Promise<AlarmStatus | null> {
  const native = device.alarms;
  if (!native) return Promise.resolve(null);
  if (native.askForPlan) return native.askForPlan().then(() => null);
  const update = queue.then(async () => {
    const planned = device.server?.planning();
    const status = await carryOutOrders(native, () => sendPlan(native));
    planned?.();
    return status;
  });
  queue = update.catch(() => null);
  return update;
}

/** The alarm of a tapped notification, read from the whole agenda: the filters of the list do not matter. */
export async function loadAlarm(source: string) {
  const { entryId, alarmId } = alarmOfSource(source);
  let { entry } = await loadEntryContext(entryId);
  if (!entry && source.startsWith(quickSource)) {
    // Created on an event notification, it enters the agenda with the next plan.
    await configureAlerts();
    ({ entry } = await loadEntryContext(entryId));
  }
  const alarm = entry && eventAlarms(entry).find(item => item.id === alarmId);
  return entry && alarm && { entry, alarm };
}

/** Android gives a renewal a minute, and the plan needs its part of it. */
const talkLimit = 8000;
/** How many plans one renewal makes at most, if the server always has more. */
const mostPlans = 3;
/** Android asks for it with no screen: takes what the server has, sends the plan and tells the server how the alarms are now. */
export async function renewAlerts({ request }: { request: string }) {
  let success = false;
  try {
    await device.server?.catchUp(talkLimit);
    for (let plans = 0; plans < mostPlans; plans++) {
      success = (await configureAlerts()) !== null;
      if (!success || !await device.server?.catchUp(talkLimit)) break;
    }
  } catch {
    success = false;
    // JobScheduler retries a failed renewal. The current reserve remains on disk.
  } finally {
    device.alarms?.completeRenewal(request, success);
  }
}
