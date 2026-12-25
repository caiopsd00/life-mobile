import { isDay, isTime, zoned } from './dates';
import type { AlarmPause, AlarmPauseWindow, AlarmSettings, Entry, EventAlarm, Kind } from './types';

export const maxAlarmAdvance = 7 * 24 * 60;
export const maxSnooze = 24 * 60 - 1;
export const defaultAlarmTitle = 'Despertador';
export const defaultAlarmAdvance = 30;
export const defaultAlarmNotice = 120;
export const defaultRingMinutes = 5;
/** Seconds for the alarm to rise from silence to the phone's alarm volume. */
export const maxRampSeconds = 300;
export const rampChoices = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300];
export const maxRingMinutes = 24 * 60 - 1;

/** The days dismissed in `skipDay` or `alarmSkipDay`, in order. */
export const skippedDays = (value?: string) => value ? value.split(' ') : [];
export const skipsDay = (value: string | undefined, day: string) => !!value?.includes(day);
/** Dismisses one more day and forgets those before `today`, which can no longer ring. */
export const skipAlsoDay = (value: string | undefined, day: string, today: string) =>
  [...new Set([...skippedDays(value), day])].filter(item => item >= today || item === day).sort().join(' ');

export function alarmPauseFor(entry: AlarmSettings & { kind?: Kind; skipDay?: string }): AlarmPause | undefined {
  if (entry.alarmPause) return entry.alarmPause;
  // How an old clock alarm says it is paused; in a commitment's alarm it only means switched off.
  if (entry.kind === 'alarm' && entry.alarmEnabled === false) return {};
  const skipped = entry.kind === 'alarm' ? entry.skipDay : entry.alarmSkipDay;
  const [day, ...others] = skippedDays(skipped);
  return day && !others.length ? { startDay: day, endDay: day } : undefined;
}

export function validateAlarmPause(pause: AlarmPause | null | undefined) {
  if (pause?.startDay && !isDay(pause.startDay) || pause?.endDay && !isDay(pause.endDay)) return 'Informe datas válidas para a pausa.';
  if (pause?.startDay && pause.endDay && pause.endDay < pause.startDay) return 'A data de fim deve ser igual ou posterior ao início.';
}

export function selectAlarmPauseDay(pause: AlarmPause, day: string): AlarmPause {
  if (!pause.startDay || pause.endDay || day < pause.startDay) return { startDay: day };
  return { startDay: pause.startDay, endDay: day };
}

export function alarmPauseWindow(entry: AlarmSettings, zone: string): AlarmPauseWindow | undefined {
  const pause = entry.alarmPause;
  if (!pause) return;
  return {
    ...(pause.startDay ? { startAt: +zoned(pause.startDay, '00:00', zone) } : {}),
    ...(pause.endDay ? { endBefore: +zoned(pause.endDay, '00:00', zone).plus({ days: 1 }) } : {}),
  };
}

export const isAlarmPaused = (pause: AlarmPauseWindow | undefined, at: number) =>
  !!pause && at >= (pause.startAt ?? -Infinity) && at < (pause.endBefore ?? Infinity);

const alarmAdvance = (entry: Entry) => entry.alarmOffset ?? (entry.kind === 'alarm' || entry.notifyWithAlarm ? 0 : entry.offsets[0] ?? 0);

export const primaryAlarm = 'primary';

export function newEventAlarm(id: string, defaults?: Partial<EventAlarm>): EventAlarm {
  return { id, alarmTime: '09:00', alarmOffset: defaultAlarmAdvance, alarmNoticeOffset: defaultAlarmNotice,
    sound: 'default', vibrate: true, snooze: 10, ringMinutes: defaultRingMinutes, ...defaults };
}

export function eventAlarms(entry: Entry): EventAlarm[] {
  if (entry.kind !== 'alarm' && entry.alarms?.length) return entry.alarms;
  const offsets = entry.alarmOffset !== undefined || entry.kind === 'alarm' || entry.notifyWithAlarm || !entry.offsets.length
    ? [alarmAdvance(entry)] : [...new Set(entry.offsets)];
  return offsets.map((alarmOffset, index) => ({
    id: index === 0 ? primaryAlarm : `previous-${alarmOffset}`,
    alarmOffset, alarmTime: entry.alarmTime, alarmNoticeOffset: entry.alarmNoticeOffset, alarmPause: entry.alarmPause, alarmGroup: entry.alarmGroup,
    alarmSkipDay: entry.alarmSkipDay, alarmEnabled: entry.alarmEnabled, sound: entry.sound, alarmTone: entry.alarmTone,
    vibrate: entry.vibrate, snooze: entry.snooze, ringMinutes: entry.ringMinutes, rampSeconds: entry.rampSeconds,
  }));
}

export const alarmSource = (entry: Entry, alarm: EventAlarm) => alarm.id === primaryAlarm ? entry.id : `${entry.id}:alarm:${alarm.id}`;
/** The entry and alarm behind an alarm source, as the notifications carry it. */
export function alarmOfSource(source: string) {
  if (source.startsWith(quickSource)) return { entryId: quickAlarmId(source.slice(quickSource.length)), alarmId: primaryAlarm };
  const [entryId, alarmId = primaryAlarm] = source.split(':alarm:');
  return { entryId, alarmId };
}
/** Alarms created on event notifications ring under this source until the app saves them. */
export const quickSource = 'quick:';
export const quickAlarmId = (key: string) => `quick-${key}`;
export const alarmTitle = (entry: Entry, alarm: EventAlarm) => alarm.text?.trim() || entry.title;

export function validateAlarmSettings(alarm: AlarmSettings): string | undefined {
  if (!isTime(alarm.alarmTime)) return 'Informe um horário válido para o despertador.';
  if (alarm.alarmOffset !== undefined && (!Number.isInteger(alarm.alarmOffset) || alarm.alarmOffset < 0 || alarm.alarmOffset > maxAlarmAdvance)) return 'Use uma antecedência de até 7 dias para o despertador.';
  if (alarm.alarmNoticeOffset != null && (!Number.isInteger(alarm.alarmNoticeOffset) || alarm.alarmNoticeOffset < 0 || alarm.alarmNoticeOffset > maxAlarmAdvance)) return 'Use uma antecedência de até 7 dias para o aviso do despertador.';
  if (!Number.isInteger(alarm.snooze) || alarm.snooze < 1 || alarm.snooze > maxSnooze) return 'Use uma soneca entre 1 minuto e 23 horas e 59 minutos.';
  if (alarm.ringMinutes !== undefined && (!Number.isInteger(alarm.ringMinutes) || alarm.ringMinutes < 1 || alarm.ringMinutes > maxRingMinutes)) return 'Use um tempo de toque entre 1 minuto e 23 horas e 59 minutos.';
  if (alarm.rampSeconds !== undefined && (!Number.isInteger(alarm.rampSeconds) || alarm.rampSeconds < 0 || alarm.rampSeconds > maxRampSeconds)) return 'Use um aumento gradual de até 5 minutos.';
  return validateAlarmPause(alarm.alarmPause);
}

export const alarmRamp = (alarm: Pick<AlarmSettings, 'sound' | 'rampSeconds'>) => alarm.rampSeconds ?? (alarm.sound === 'gentle' ? 60 : 0);
