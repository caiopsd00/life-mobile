import type { AlertJob } from '../model';
import { creationDefaults } from '../settings/creationDefaults';
import { loadDisplaySettings } from '../storage';
import type { PhoneAlarms } from './phoneAlarms';

/**
 * Saving an alarm switches it on: a ring dismissed before counts again. Android brings them all back at once, so none returns
 * while one of them only went to another time: it would ring at both.
 */
export async function restoreSaved(native: PhoneAlarms, source: string) {
  if (!native.heldRings().some(ring => ring.source === source && ring.original > Date.now())) await native.restoreDispensed(source);
}

/** Rings an alarm once more, with the app's default snooze, as every alarm of the plan carries. */
export async function ringOnceMore(native: PhoneAlarms, job: AlertJob, at: number) {
  const groupSnooze = creationDefaults((await loadDisplaySettings())?.defaults).alarm.snooze;
  return native.ringAgain(JSON.stringify({ ...job, groupSnooze }), at);
}
