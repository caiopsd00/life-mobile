import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { DateTime } from 'luxon';
import { alarmPauseWindow, alarmSource, effectiveMode, entryAlerts, eventAlarms, planAlerts, type AlarmPauseWindow } from './model';
import { loadData } from './storage';

export type AlarmStatus = { exact: boolean; notifications: boolean; fullScreen: boolean; alarmChannel: boolean; reminderChannel: boolean };
export type AlarmTone = { title: string; uri: string };
export const alarms = requireOptionalNativeModule<{
  status: () => AlarmStatus;
  replace?: (jobs: string, activeSources: string[]) => Promise<AlarmStatus>;
  replaceWithPauses?: (jobs: string, activeSources: string[], pauses: string) => Promise<AlarmStatus>;
  replacePlan?: (jobs: string, signatures: string, pauses: string, generatedAt: number, replenishAt: number) => Promise<AlarmStatus>;
  completeRenewal?: (request: string, success: boolean) => void;
  listAlarmSounds?: () => Promise<AlarmTone[]>;
  requestExact: () => void;
  requestNotifications: () => void;
  requestFullScreen: () => void;
}>('LifeAlarms');

const fingerprint = (value: unknown) => bytesToHex(sha256(utf8ToBytes(JSON.stringify(value))));

let queue = Promise.resolve<AlarmStatus | null>(null);

export function configureAlerts() {
  const native = alarms;
  if (!native) return Promise.resolve(null);
  const update = queue.then(async () => {
    const { entries, calendars } = await loadData();
    const calendarById = new Map(calendars.map(calendar => [calendar.id, calendar]));
    const pauses: Record<string, AlarmPauseWindow> = Object.create(null);
    const signatures: Record<string, string> = Object.create(null);
    const activeSources: string[] = [];
    const audibleSources: string[] = [];
    for (const entry of entries) {
      const calendar = entry.calendarId === null ? undefined : calendarById.get(entry.calendarId);
      if (!entry.enabled || (entry.calendarId !== null && !calendar)) continue;
      const mode = effectiveMode(entry, calendar);
      if (mode === 'silent') continue;
      // Invalidate queued turns/snoozes when the occurrence was removed or moved.
      // Keep the signature stable when only the title or visual settings change.
      const timing = fingerprint([entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.allDay, entry.zone,
        entry.frequency, entry.interval, entry.weekdays, entry.until, entry.skipDay, entry.completed,
        entry.icalSchedule, entry.recurrenceRange, entry.recurrenceShift]);
      if (entryAlerts(entry, calendar).notification) {
        signatures[entry.id] = fingerprint([timing, entry.offsets, entry.notificationTime ?? entry.alarmTime]);
      }
      if (mode !== 'alarm') continue;
      for (const alarm of eventAlarms(entry)) {
        if (alarm.alarmEnabled === false) continue;
        const id = alarmSource(entry, alarm);
        const pause = alarmPauseWindow(alarm, entry.zone);
        if (pause) pauses[id] = pause;
        signatures[id] = fingerprint([timing, alarm.alarmTime, alarm.alarmOffset, alarm.alarmSkipDay, alarm.alarmNoticeOffset, signatures[id]]);
        activeSources.push(id);
        if (!pause && alarm.sound !== 'silent') audibleSources.push(id);
      }
    }
    const now = DateTime.local();
    const { jobs, replenishAt } = planAlerts(entries, calendars, now);
    if (native.replacePlan) {
      return native.replacePlan(JSON.stringify(jobs), JSON.stringify(signatures), JSON.stringify(pauses), +now, replenishAt ?? 0);
    }
    if (native.replaceWithPauses) return native.replaceWithPauses(JSON.stringify(jobs), activeSources, JSON.stringify(pauses));
    return native.replace?.(JSON.stringify(jobs.filter(job => job.mode !== 'alarm' || job.sound !== 'silent')), audibleSources) ?? null;
  });
  queue = update.catch(() => null);
  return update;
}

export async function renewAlerts({ request }: { request: string }) {
  let success = false;
  try {
    success = (await configureAlerts()) !== null;
  } catch {
    // JobScheduler retries a failed renewal. The current reserve remains on disk.
  } finally {
    alarms?.completeRenewal?.(request, success);
  }
}
