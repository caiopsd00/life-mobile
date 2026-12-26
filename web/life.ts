import { Settings } from 'luxon';
import { configureAlerts } from '../core/alarms/alarms';
import { device } from '../core/device';
import type { ViewState } from '../core/protocol/viewFormat';
import { defaultDisplaySettings, type DisplaySettings } from '../core/settings/displaySettings';
import { errorMessage } from '../core/shared/text';
import type { Overview } from '../core/storage';
import { hearPhone, phone, ringingEntries } from './phone/told';
import { askedSoFar, readEntries, readState } from './server';
import { loadHome } from './storage';

export type LifeData = {
  overview: Overview; display: DisplaySettings; state: ViewState;
  /** Goes up each time something changed, for the screens to read again. */
  revision: number;
  /** Goes up with it, and also when something was asked only of the alarms: what waits on the phone is read again. */
  queue: number;
};
type Shown = { data?: LifeData; error?: string };

/** What the page shows of the Life, read from the server. */
let shown: Shown = {};
const followers = new Set<() => void>();
export const lifeNow = () => shown;
export function followLife(follower: () => void) {
  followers.add(follower);
  return () => void followers.delete(follower);
}
function show(next: Shown) {
  shown = next;
  for (const follower of followers) follower();
}
/** The alarms were asked for something that changes nothing in the agenda. */
export const queueChanged = () => { if (shown.data) show({ ...shown, data: { ...shown.data, queue: shown.data.queue + 1 } }); };

async function readAll() {
  try {
    for (;;) {
      const before = askedSoFar();
      const state = await readState();
      const known = shown.data;
      const same = state.version === known?.state.version;
      const home = same ? undefined : await loadHome();
      // Read here for the rings that wait to be judged by the agenda as it is, whatever screen is open.
      const entries = same || !state.editable ? phone.entries : await readEntries('alarms', ringingEntries(state.device));
      // Something asked meanwhile may be missing in part of it.
      if (askedSoFar() !== before) continue;
      hearPhone(state);
      phone.entries = entries;
      device.workspace = state.device?.workspace;
      // What is made here is of the days and times of the phone, where it rings.
      Settings.defaultZone = state.editable && state.device ? state.device.zone : 'system';
      if (!home) {
        if (shown.error || JSON.stringify(state) !== JSON.stringify(known!.state)) show({ data: { ...shown.data!, state } });
        return;
      }
      const { overview, display = defaultDisplaySettings } = home;
      // The same agendas keep being the same object, so the screens do not work everything out again.
      const calendars = known && JSON.stringify(known.overview.calendars) === JSON.stringify(overview.calendars) ? known.overview.calendars : overview.calendars;
      phone.calendars = calendars;
      show({ data: { overview: { ...overview, calendars }, display, state, revision: (known?.revision ?? 0) + 1, queue: (shown.data?.queue ?? 0) + 1 } });
      return;
    }
  } catch (failure) { show({ ...shown, error: errorMessage(failure, 'Não consegui ler o Life.') }); }
}

let reading: Promise<void> | undefined;
let next: Promise<void> | undefined;
const begin = () => reading = readAll().finally(() => { reading = undefined; });
/** Looks for news, unless that is already being done. */
export const refresh = () => { if (!reading) void begin(); };
/** Reads everything as it is from now on. A failure goes to the screen, and the next try comes by itself. */
export function reload(): Promise<void> {
  // The one being read began before.
  return reading ? next ??= reading.then(() => { next = undefined; return begin(); }) : begin();
}

/** What the rules of the Life ask for around each change: makes it, reads what is on screen again and asks the phone for a new plan of alerts. */
export async function write(job: () => Promise<unknown>) {
  // What did not go through may have been done in part.
  try { await job(); } finally { await reload(); }
  // Already saved, it reaches the alarms even without this: the phone makes a plan with whatever comes to it.
  await configureAlerts().catch(() => undefined);
  queueChanged();
}
