import { readPanelAddress } from '../airDomo/address';
import { moveRoutineAlarm, readRoutineAlarms, type RoutineAlarm } from '../airDomo/panelApi';
import { device } from '../device';
import { ofRoutine, type PanelAlarm, routinePrefix } from './panelAlarms';

/** The messages of the day that will still call him, as the panel last told: while it does not answer, they stay. */
let alarms: RoutineAlarm[] = [];
const keep = (next: RoutineAlarm[]) => { const changed = JSON.stringify(next) !== JSON.stringify(alarms); alarms = next; return changed; };
const named = (source: string) => alarms.find(({ id }) => routinePrefix + id === source);

/** Asks the panel again; tells whether something changed. */
export async function askRoutineAlarms() {
  const address = await readPanelAddress();
  return keep(address ? await readRoutineAlarms(address) : []);
}

/** Every alarm of the panel still to ring: the ones the phone holds and the messages of the day, which the panel only makes ready at their hour. */
export function panelRings(): PanelAlarm[] {
  const now = Date.now();
  return [...device.alarms?.panelAlarms?.() ?? [], ...alarms.filter(({ at }) => at > now)
    .map(({ id, title, own, due, at, from, limit }): PanelAlarm => ({ source: routinePrefix + id, title, at, original: own, waiting: false, limit, routine: { due, from } }))];
}

/** When the message of this alarm is made ready, as it is now. */
export const messageDue = (source: string) => named(source)?.due;
/**
 * Takes one of these alarms from `at` to `to`, and its message to `due`; without it, the message stays, or goes along to ring before
 * it. False when it no longer waits for `at`, as when the guest said another hour meanwhile.
 */
async function moveRoutine(source: string, at: number, to: number, due?: number) {
  await askRoutineAlarms();
  const alarm = named(source);
  if (alarm?.at !== at) return false;
  keep(await moveRoutineAlarm(await readPanelAddress(), { id: alarm.id, at: to, due: due ?? Math.min(alarm.due, to) }));
  // One about to ring is asked for at its new time.
  device.alarms?.checkAirDomo?.();
  return true;
}
/** Takes a ring to another time, wherever it is kept. */
export const moveRing = async (source: string, at: number, to: number, due?: number) => ofRoutine(source) ? moveRoutine(source, at, to, due) : await device.alarms?.moveAlarm(source, at, to);
