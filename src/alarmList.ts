import { DateTime } from 'luxon';
import { alarmPauseFor, alarmSource, alarmTitle, dayKey, eventAlarms, nextAlarmFiring, scheduleStandaloneAlarm,
  type AlarmPause, type Entry, type EventAlarm } from './model';
import { repeatLabel } from './alarmLabels';

/** How far ahead the next ring can be dismissed from the list. */
export const dismissWindow = 12 * 3_600_000;

export type AlarmCardState = {
  entry: Entry; alarm: EventAlarm; source: string; title: string;
  /** HH:mm shown on the card; also the sort key, so the list keeps clock order whether on or off. */
  time: string; minuteOfDay: number;
  /** Will ring: switched on with a future ring or a pending snooze. */
  active: boolean;
  /** Switching it on would make it ring (a past commitment cannot). */
  canRing: boolean;
  nextAt?: number; nextDay?: string; snoozedUntil?: number;
  /** "Todos os dias", "Dias úteis", "Amanhã"… */
  dayLabel: string;
  /** "Retomar sábado" while a longer pause holds the alarm. */
  pauseLabel?: string;
  dismissible: boolean;
};

const weekdayNames = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo'];

function relativeDay(at: DateTime, now: DateTime) {
  const days = Math.round(at.startOf('day').diff(now.startOf('day'), 'days').days);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Amanhã';
  const local = at.setLocale('pt-BR');
  return days > 1 && days < 7 ? local.toFormat('cccc').replace(/^./, c => c.toUpperCase()) : local.toFormat('ccc, dd/MM');
}

function pauseLabel(pause: AlarmPause | undefined, now: DateTime) {
  if (!pause || pause.startDay && pause.startDay === pause.endDay) return;
  const today = dayKey(now);
  if (pause.endDay && pause.endDay < today) return;
  if (pause.startDay && pause.startDay > today) return `Pausa a partir de ${DateTime.fromISO(pause.startDay).toFormat('dd/MM')}`;
  if (!pause.endDay) return 'Pausado';
  const resume = DateTime.fromISO(pause.endDay).plus({ days: 1 });
  const days = Math.round(resume.diff(now.startOf('day'), 'days').days);
  if (days <= 1) return 'Retomar amanhã';
  return days < 7 ? `Retomar ${weekdayNames[resume.weekday - 1]}` : `Retomar ${resume.toFormat('dd/MM')}`;
}

/** The entry as switching this alarm on or off saves it. Switching on always leaves a next ring when one exists. */
export function setAlarmActive(entry: Entry, alarm: EventAlarm, active: boolean, now: DateTime = DateTime.local()): Entry {
  const today = dayKey(now.setZone(entry.zone));
  // A pause that already started would keep the alarm silent after the user switched it on.
  const keepPause = (pause?: AlarmPause | null) => pause?.startDay && pause.startDay > today ? pause : null;
  if (entry.kind === 'alarm') {
    if (!active) return { ...entry, enabled: false };
    const next = { ...entry, enabled: true, skipDay: '', alarmSkipDay: '', alarmPause: keepPause(entry.alarmPause) };
    const passed = next.frequency === 'none' && +DateTime.fromISO(`${next.startDay}T${next.startTime}`, { zone: next.zone }) <= +now;
    return passed ? scheduleStandaloneAlarm(next, now) : next;
  }
  return {
    ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : active
      ? { ...item, alarmEnabled: true, alarmSkipDay: '', alarmPause: keepPause(item.alarmPause) }
      : { ...item, alarmEnabled: false }),
  };
}

/** Skips only the next ring; a one-time alarm simply switches off. */
export function dismissNextRing(entry: Entry, alarm: EventAlarm, day: string): Entry {
  if (entry.kind === 'alarm') return entry.frequency === 'none' ? { ...entry, enabled: false } : { ...entry, skipDay: day };
  return { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? { ...item, alarmSkipDay: day } : item) };
}

export function alarmCards(entries: Entry[], now: DateTime, snoozes: ReadonlyMap<string, number> = new Map()): AlarmCardState[] {
  const cards = entries.flatMap(entry => eventAlarms(entry).map((alarm): AlarmCardState => {
    const standalone = entry.kind === 'alarm';
    const source = alarmSource(entry, alarm);
    const saved = entry.enabled && (standalone || alarm.alarmEnabled !== false);
    const next = saved ? nextAlarmFiring(entry, now, alarm) : undefined;
    const switchedOn = setAlarmActive(entry, alarm, true, now);
    const would = next ?? nextAlarmFiring(switchedOn, now, eventAlarms(switchedOn).find(item => item.id === alarm.id) ?? alarm);
    const snoozedUntil = saved ? snoozes.get(source) : undefined;
    const shown = would ? DateTime.fromMillis(would.at).setZone(now.zone) : undefined;
    const time = shown?.toFormat('HH:mm') ?? (!standalone && entry.allDay ? alarm.alarmTime : entry.startTime);
    const [hours, minutes] = time.split(':').map(Number);
    const repeating = entry.frequency !== 'none' || !!entry.icalSeries;
    const active = saved && (next !== undefined || snoozedUntil !== undefined);
    return {
      entry, alarm, source, title: alarmTitle(entry, alarm), time, minuteOfDay: hours * 60 + minutes,
      active, canRing: would !== undefined, nextAt: next?.at, nextDay: next?.day, snoozedUntil,
      dayLabel: repeating && standalone ? repeatLabel(entry) : shown ? relativeDay(shown, now) : repeatLabel(entry),
      pauseLabel: saved ? pauseLabel(alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay, alarmPause: entry.alarmPause } : alarm), now) : undefined,
      dismissible: active && snoozedUntil === undefined && next !== undefined && next.at - +now <= dismissWindow,
    };
  }));
  return cards.sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
}
