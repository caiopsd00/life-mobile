import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { requireOptionalNativeModule } from 'expo';
import { DateTime } from 'luxon';
import {
  alarmOfSource, alarmPauseWindow, alarmRamp, alarmSource, alertZone, calendarNotifies, defaultRingMinutes, effectiveMode, entryAlerts, eventAlarms, heldRing, isFinished, ringKeptApart,
  notifiesPhone, occurrences, planEntryAlerts, quickAlarmId, quickSource, reminderCalendarLabel, reminderDetails, type AlarmDefaults, type AlertJob, type Calendar, type Entry, type EventAlarm, type AlarmPauseWindow, type QuickAlarm, type ReminderDetails,
} from '../model';
import { creationDefaults } from '../settings/creationDefaults';
import { keepAlarmEntries, loadAlarmEntries, loadDisplaySettings, loadEntryContext, loadOverview, saveEntry } from '../storage';
import { goesOnIn, takeMovedSeries, tookOver } from '../shared/takenOver';
import { uiSlice } from '../shared/uiSlice';
import { quickAlarmEntry, type QuickAlarmRequest } from './quickAlarm';
import { changedAlarms } from './alarmEdits';
import { snoozesBySource, type Snooze } from './alarmList';
import type { Dismissal } from './dismissals';

export type AlarmStatus = { exact: boolean; notifications: boolean; fullScreen: boolean; overlay: boolean; alarmChannel: boolean; alarmHeadsUp: boolean; reminderChannel: boolean; backgroundAllowed: boolean; bootReceiver?: boolean };
export type AlarmDiagnostics = {
  armedFor?: number; lastArmedFor?: number; receivedAt?: number; serviceAt?: number;
  activityCreatedAt?: number; screenRequestAt?: number; automaticScreenAt?: number; directRequestAt?: number; directScreenAt?: number; screenConditions?: string;
  ringingAt?: number; audioAt?: number; vibrationAt?: number; screenAt?: number; failureAt?: number; failure?: string;
};
export type AlarmTone = { title: string; uri: string };
/** The alarms module, built into the same APK; absent only outside Android, as in the tests. */
export const alarms = requireOptionalNativeModule<{
  status: () => AlarmStatus;
  diagnostics: () => AlarmDiagnostics;
  replacePlan: (jobs: string, signatures: string, pauses: string, generatedAt: number, replenishAt: number, held: string) => Promise<AlarmStatus>;
  completeRenewal: (request: string, success: boolean) => void;
  /** Asks the Air Domo panel every 5 minutes for the guest messages that need the host; an empty address stops it. */
  watchAirDomo: (address: string) => Promise<void>;
  /** Asks it right now: a case just solved or archived there ends its alarm, which nothing on the phone turns off. */
  checkAirDomo: () => void;
  listAlarmSounds: () => Promise<AlarmTone[]>;
  /** Plays a sound once, for the user to choose; null plays the system's alarm sound. It replaces the one that plays. */
  playAlarmSound: (uri: string | null) => Promise<void>;
  stopAlarmSound: () => Promise<void>;
  requestExact: () => Promise<boolean | void>;
  requestNotifications: () => Promise<void>;
  requestFullScreen: () => Promise<boolean | void>;
  requestOverlay: () => Promise<boolean | void>;
  openChannelSettings: (mode: 'alarm' | 'notification') => Promise<void>;
  /** Snoozes waiting to ring again, by alarm source. */
  snoozes: () => Snooze[];
  /** Every ring that no longer depends on the plan: the snoozes, and also the ones in the queue, ringing or late. */
  heldRings: () => Snooze[];
  /** Moves only the ring at this time to `to`, earlier or later. False when it no longer waits, or `to` passed or falls in a pause. */
  moveAlarm: (source: string, at: number, to: number) => Promise<boolean>;
  /** Rings once more, at this time, an alarm (`AlertJob`) whose own time passed. False while it rings or waits, or in a pause. */
  ringAgain: (job: string, at: number) => Promise<boolean>;
  /** The sources of the alarms `ringAgain` still keeps, waiting, ringing or snoozed. */
  reactivated: () => string[];
  /** Turns off the ring at this time, upcoming, postponed, in snooze or in the queue, and records it among the dismissed ones; not the one that rings now. */
  dismissAlarm: (source: string, at: number) => Promise<boolean>;
  /** Brings back a ring `dismissAlarm` turned off, as it was; false when it can no longer ring. */
  undoDismissal: (source: string, at: number) => Promise<boolean>;
  cancelSnooze: (source: string) => Promise<boolean>;
  dispensed: () => { source: string; at: number }[];
  /** Recently dismissed alarms; each new one clears those dismissed more than 12 hours earlier. */
  dismissals: () => Dismissal[];
  restoreDispensed: (source: string) => Promise<void>;
  /** Dismisses this ring once more, after `restoreDispensed` brought it back. */
  dispenseAgain: (source: string, at: number) => Promise<boolean>;
  /** Alarms created with the buttons of event notifications, not yet saved in the agenda. */
  quickAlarms: () => QuickAlarmRequest[];
  acknowledgeQuickAlarms: (keys: string[]) => Promise<void>;
  /** The event notifications on screen: the event of each one and when its occurrence starts. */
  eventNotices: () => Promise<{ tag: string; source: string; start: number }[]>;
  /** Brings back, in silence, the notifications of events already notified and still ahead. */
  restoreEventNotices: () => Promise<void>;
  /** The same, only the first time after each installation of the APK. */
  restoreEventNoticesOnce: () => Promise<void>;
  removeEventNotices: (tags: string[]) => Promise<void>;
  /** The events (`EventNotice[]`) of the notifications on screen as they are now: what changed in them shows in silence. */
  updateEventNotices: (events: string) => Promise<void>;
  /** The source of the alarm whose notification the user tapped, once for each tap. */
  takeOpenedAlarm: () => string | null;
}>('LifeAlarms');

// The rings that wait, and the dismissed ones, which "Desativados" still names and "Desfazer" brings back.
keepAlarmEntries(() => {
  try { return [...new Set([...alarms?.heldRings() ?? [], ...alarms?.dismissals() ?? []].map(({ source }) => alarmOfSource(source).entryId))]; } catch { return []; }
});

/** The snooze or postponed ring an alarm waits for. */
export function pendingSnooze(source: string) {
  try { return snoozesBySource((alarms?.snoozes() ?? []).filter(item => item.at > Date.now())).get(source); } catch { return undefined; }
}

/** The rings Android holds apart from the plan: in a snooze, moved, in the queue or ringing now. */
export function heldRings(): Snooze[] {
  try { return alarms?.heldRings() ?? []; } catch { return []; }
}

/** Whether the user already dismissed this ring before its time. */
export function wasDispensed(source: string, at: number) {
  try { return !!alarms?.dispensed().some(item => item.source === source && item.at === at); } catch { return false; }
}

/**
 * Saving an alarm switches it on: a ring dismissed before counts again. Android brings them all back at once, so none returns
 * while one of them only went to another time: it would ring at both.
 */
export async function restoreSavedAlarm(source: string) {
  if (!alarms?.heldRings().some(ring => ring.source === source && ring.original > Date.now())) await alarms?.restoreDispensed(source);
}

/** The same for the alarms an edit changed, in the records it reached. */
export async function restoreSavedAlarms(before: Entry, after?: Entry, ids: Iterable<string> = [before.id]) {
  if (after) for (const id of new Set(ids)) for (const alarm of changedAlarms(before, after)) await restoreSavedAlarm(alarmSource({ ...after, id }, alarm));
}

/** Rings an alarm once more today, with the app's default snooze, as every alarm of the plan carries. */
export async function ringAgainToday(job: AlertJob, at: number) {
  const groupSnooze = creationDefaults((await loadDisplaySettings())?.defaults).alarm.snooze;
  return !!await alarms?.ringAgain(JSON.stringify({ ...job, groupSnooze }), at);
}

/**
 * What the plan carries of the alarm new ones start as: the one the buttons of an event notification create, and the snooze of
 * alarms snoozed together when theirs differ.
 */
const plannedAlarm = (defaults: AlarmDefaults): QuickAlarm => ({ sound: defaults.sound === 'gentle' ? 'default' : defaults.sound, toneUri: defaults.alarmTone?.uri,
  vibrate: defaults.vibrate, snooze: defaults.snooze, ringMinutes: defaults.ringMinutes ?? defaultRingMinutes, rampSeconds: alarmRamp(defaults), groupSnooze: defaults.snooze });
export const samePlannedAlarm = (a: AlarmDefaults, b: AlarmDefaults) => JSON.stringify(plannedAlarm(a)) === JSON.stringify(plannedAlarm(b));

const fingerprint = (value: unknown) => bytesToHex(sha256(utf8ToBytes(JSON.stringify(value))));

let queue = Promise.resolve<AlarmStatus | null>(null);
const timingFingerprints = new WeakMap<Entry, string>();
/** Tells an alarm or an event from what it was. It stays the same when only the title or visual settings change. */
function timingFingerprint(entry: Entry) {
  let timing = timingFingerprints.get(entry);
  if (!timing) {
    timing = fingerprint([entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.allDay, entry.zone,
      entry.frequency, entry.interval, entry.weekdays, entry.until, entry.skipDay, entry.completed,
      entry.icalSchedule, entry.recurrenceRange, entry.recurrenceShift]);
    timingFingerprints.set(entry, timing);
  }
  return timing;
}
const signatureCache = new WeakMap<Entry, Map<string, string>>();
function cachedFingerprint(entry: Entry, id: string, value: () => unknown) {
  let known = signatureCache.get(entry);
  if (!known) signatureCache.set(entry, known = new Map());
  let signature = known.get(id);
  if (signature === undefined) known.set(id, signature = fingerprint(value()));
  return signature;
}
const planned = new WeakMap<Entry, {
  mode: string;
  calendarLabel?: string;
  notifies: boolean;
  zone: string | null;
  from: number;
  until: number;
  plan: ReturnType<typeof planEntryAlerts>;
}>();

let quickAlarmsSaved = false;
/** Whether alarms created on notifications were saved in the agenda since the last call, so the screen reloads them. */
export function takeQuickAlarmsSaved() {
  const saved = quickAlarmsSaved;
  quickAlarmsSaved = false;
  return saved;
}

/** Saves the alarms created on event notifications as one-time alarms; resolves to the requests now in the agenda. */
async function saveQuickAlarms(defaults: AlarmDefaults, now: DateTime) {
  const saved: string[] = [];
  for (const request of alarms?.quickAlarms() ?? []) {
    if (!(await loadEntryContext(quickAlarmId(request.key))).entry) {
      const entry = quickAlarmEntry(request, (await loadEntryContext(request.event)).entry?.title, defaults, now);
      if (!entry) continue;
      await saveEntry(entry);
      quickAlarmsSaved = true;
    }
    saved.push(request.key);
  }
  return saved;
}

/** The event of a notification on screen, by its `tag`, as an alert of the plan has it. */
type EventNotice = Pick<AlertJob, 'id' | 'source' | 'title'> & { tag: string; reminder: ReminderDetails };

/** What the plan says of a ring Android holds: the ring as it is now, that it is of a finished occurrence, or that it no longer exists. */
type Verdict = AlertJob | 'finished' | false;
const reopened = (entry: Entry): Entry => ({ ...entry, completed: [], status: undefined, occurrenceStatuses: undefined });

/** The open occurrence of the event that starts at this moment. */
function openAt(entry: Entry | undefined, start: number) {
  if (!entry?.enabled) return;
  // A whole day is a date: before a trip, the plan took its midnight in another zone, nearer to this day than to the next.
  const apart = entry.allDay ? 12 * 3_600_000 : 0;
  const near = (sign: number) => DateTime.fromMillis(start + sign * (apart + 60_000));
  return occurrences(entry, near(-1), near(1)).find(item => Math.abs(+item.start - start) <= apart
    && !isFinished(item));
}

/** Whether `item` has occurrences that were of the record `id`: kept apart from it, or in the series that goes on from it. */
const cameFrom = (item: Entry, id: string) => tookOver(item.id, id) || item.icalParentId === id;

/** The ring this alarm had at this time, among the commitments with an alarm as they are now: still its own, or of who took it over. */
export function ringAmong(entries: Entry[], source: string, at: number, asked = false, zone?: string, read = (entry: Entry) => entry): { ring: AlertJob; entry: Entry; alarm: EventAlarm } | undefined {
  const { entryId, alarmId } = alarmOfSource(source);
  const alarmOn = (entry: Entry) => eventAlarms(entry).find(item => item.id === alarmId && (asked || entry.enabled && item.alarmEnabled !== false));
  const entry = entries.find(item => item.id === entryId);
  const own = entry && alarmOn(entry);
  const kept = entry && own && heldRing(read(entry), own, at, asked, zone);
  if (kept) return { ring: kept, entry, alarm: own };
  // First who is known to have taken it over: two series divided at the same moment look alike in their records.
  const heirs = [(item: Entry) => cameFrom(item, entryId), (item: Entry) => !!entry && goesOnIn(entry, item)];
  for (const isHeir of heirs) for (const item of entries) {
    const alarm = isHeir(item) ? alarmOn(item) : undefined;
    const ring = alarm && (item.icalParentId !== entryId ? heldRing(read(item), alarm, at, asked) : entry && ringKeptApart(entry, read(item), alarm, at, asked));
    if (ring) return { ring, entry: item, alarm };
  }
}

/**
 * Takes off the screen the notifications of events deleted, completed, moved to another time or in an agenda without
 * notifications, and gives the others the name and the end their event has now, also when only that occurrence changed.
 */
async function followNotices(native: NonNullable<typeof alarms>, calendarById: Map<string, Calendar>, entries: Entry[]) {
  const stale: string[] = [];
  const current: EventNotice[] = [];
  for (const { tag, source, start } of await native.eventNotices()) {
    const { entry: own } = await loadEntryContext(source);
    const entry = openAt(own, start) ? own : entries.find(item => cameFrom(item, source) && openAt(item, start));
    const item = openAt(entry, start);
    const calendar = calendarById.get(entry?.calendarId ?? '');
    if (!entry || !item || (calendar && !calendarNotifies(calendar))) stale.push(tag);
    // The start goes as the notification knows it: a whole day read in another zone is still the same notification.
    else current.push({ tag, id: `${item.key}:0`, source: entry.id, title: entry.title, reminder: { ...reminderDetails(entry, calendar, item), start } });
  }
  if (stale.length) await native.removeEventNotices(stale);
  if (current.length) await native.updateEventNotices(JSON.stringify(current));
}

export function configureAlerts() {
  const native = alarms;
  if (!native) return Promise.resolve(null);
  const update = queue.then(async () => {
    const now = DateTime.local();
    const defaults = creationDefaults((await loadDisplaySettings())?.defaults).alarm;
    const fromNotifications = await saveQuickAlarms(defaults, now);
    const overview = await loadOverview();
    const entries = await loadAlarmEntries(overview, true, now);
    const { calendars } = overview;
    const quickAlarm = plannedAlarm(defaults);
    const { groupSnooze } = quickAlarm;
    const calendarById = new Map(calendars.map(calendar => [calendar.id, calendar]));
    const pauses: Record<string, AlarmPauseWindow> = Object.create(null);
    const signatures: Record<string, string> = Object.create(null);
    const slice = uiSlice();
    const jobs: AlertJob[] = [];
    let replenishAt: number | undefined;
    for (const entry of entries) {
      if (slice.due()) await slice.pause();
      const calendar = entry.calendarId === null ? undefined : calendarById.get(entry.calendarId);
      if (!entry.enabled || (entry.calendarId !== null && !calendar)) continue;
      const mode = effectiveMode(entry, calendar);
      if (mode === 'silent') continue;
      const calendarLabel = reminderCalendarLabel(calendar);
      const notifies = notifiesPhone(entry, calendar);
      let cached = planned.get(entry);
      if (!cached || cached.mode !== mode || cached.calendarLabel !== calendarLabel || cached.notifies !== notifies || cached.zone !== now.zoneName || +now < cached.from || +now >= cached.until) {
        const plan = planEntryAlerts(entry, calendar, now);
        const until = plan.jobs.reduce((next, job) => Math.min(next, job.at), plan.replenishAt ?? Infinity);
        cached = { mode, calendarLabel, notifies, zone: now.zoneName, from: +now, until, plan };
        planned.set(entry, cached);
      }
      for (const job of cached.plan.jobs) {
        jobs.push(job.mode === 'alarm' ? { ...job, groupSnooze } : job.reminder && !job.reminder.allDay ? { ...job, quickAlarm } : job);
      }
      if (cached.plan.replenishAt !== undefined) replenishAt = Math.min(replenishAt ?? Infinity, cached.plan.replenishAt);
      const timing = timingFingerprint(entry);
      // An alarm shares this signature: turning its agenda's notifications off must not end its snooze.
      if (mode === 'alarm' ? entryAlerts(entry, calendar).notification : notifies) {
        signatures[entry.id] = cachedFingerprint(entry, entry.id, () => [timing, entry.offsets, entry.notificationTime ?? entry.alarmTime]);
      }
      if (mode !== 'alarm') continue;
      for (const alarm of eventAlarms(entry)) {
        if (alarm.alarmEnabled === false) continue;
        const id = alarmSource(entry, alarm);
        const pause = alarmPauseWindow(alarm, alertZone(entry, now));
        if (pause) pauses[id] = pause;
        const previous = signatures[id];
        // The alarm signature folds in the notification signature when both share an id.
        signatures[id] = cachedFingerprint(entry, `${id}\u0000${previous ?? ''}`,
          () => [timing, alarm.alarmTime, alarm.alarmOffset, alarm.alarmSkipDay, alarm.alarmNoticeOffset, previous]);
      }
    }
    // The commitment may have lost its alarm, or kept only its notification: then nothing of it rings anymore.
    const withAlarm = entries.filter(entry => entryAlerts(entry, calendarById.get(entry.calendarId ?? '')).alarm);
    const offSignature = (entry: Entry, alarm: EventAlarm) => fingerprint(['off', timingFingerprint(entry), alarm.alarmTime, alarm.alarmOffset]);
    // An alarm that is off but rings once more today is not in the plan, and still has to be known by Android.
    const again = new Set(native.reactivated());
    for (const entry of again.size ? withAlarm : []) for (const alarm of eventAlarms(entry)) {
      const id = alarmSource(entry, alarm);
      if (again.has(id)) signatures[id] ??= offSignature(entry, alarm);
    }
    // In a series that went to other days, the ring now at that time is of another occurrence: it rings.
    const moved = takeMovedSeries();
    const wentAway = (source: string) => moved.has(alarmOfSource(source).entryId);
    for (const source of new Set(native.dispensed().map(item => item.source))) if (wentAway(source)) await native.restoreDispensed(source);
    // A snooze or a moved ring stays while its alarm still has that very ring, whatever changed in the other days. With its
    // occurrence now apart from the series, or in the series that goes on from it, it is the ring of that one, and so is a dismissal.
    const held: Record<string, Verdict> = Object.create(null);
    const ids = new Set(entries.map(entry => entry.id));
    // Told as it is now: a new repetition or agenda can give the same ring another identity, and an edit another name.
    const ringNow = (source: string, at: number, asked = false, zone?: string, read?: (entry: Entry) => Entry): AlertJob | undefined => {
      const found = ringAmong(withAlarm, source, at, asked, zone, read);
      if (!found) return;
      if (found.ring.source !== source) signatures[found.ring.source] ??= offSignature(found.entry, found.alarm);
      return { ...found.ring, groupSnooze };
    };
    for (const { source, original, again: asked, zone } of native.heldRings()) {
      const ring: Verdict = !wentAway(source) && (ringNow(source, original, asked, zone)
        ?? (ringNow(source, original, asked, zone, reopened) ? 'finished' : false));
      // Of a record that is gone only the ring another one took over is known.
      if (ring || ids.has(alarmOfSource(source).entryId)) held[`${source}@${original}`] = ring;
    }
    for (const { source, at } of native.dispensed()) {
      const ring = ringNow(source, at);
      if (ring) held[`${source}@${at}`] = ring;
    }
    // What was turned off, also today and already past, is listed under the alarm it is of now.
    for (const { source, original } of native.dismissals()) {
      const ring = wentAway(source) ? undefined : ringNow(source, original, true);
      if (ring && ring.source !== source) held[`${source}@${original}`] ??= ring;
    }
    jobs.sort((a, b) => a.at - b.at);
    const status = await native.replacePlan(JSON.stringify(jobs), JSON.stringify(signatures), JSON.stringify(pauses), +now, replenishAt ?? 0, JSON.stringify(held));
    // From here on the plan just sent rings them, so Android drops its own copies.
    if (fromNotifications.length) await native.acknowledgeQuickAlarms(fromNotifications);
    // The alerts are already armed: a notification left on screen is not a failure of the plan.
    await followNotices(native, calendarById, entries).catch(() => undefined);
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

export async function renewAlerts({ request }: { request: string }) {
  let success = false;
  try {
    success = (await configureAlerts()) !== null;
  } catch {
    // JobScheduler retries a failed renewal. The current reserve remains on disk.
  } finally {
    alarms?.completeRenewal(request, success);
  }
}
