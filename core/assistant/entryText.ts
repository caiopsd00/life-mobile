import { DateTime } from 'luxon';
import { alarmDuration, alarmPauseSummary, rampLabel, repeatLabel } from '../alarms/alarmLabels';
import { repeatSummary, seriesRepeat } from '../editor/repeatSummary';
import { googleEventColors } from '../googleCalendar/update';
import {
  attendanceFor, colorNames, colors, entryAlerts, eventAlarms, eventStatus, eventStatuses, labels, nextAlarmTime, onClock, skippedDays,
  type Calendar, type Entry, type EventAlarm,
} from '../model';

/** What a record says, in the words the rest of the app uses. */
export const dayText = (day: string) => DateTime.fromISO(day).toFormat('dd/MM/yyyy');
export const beforeText = (minutes: number) => minutes ? `${alarmDuration(minutes)} antes` : 'no horário';
export const soundText = ({ sound, alarmTone }: Pick<EventAlarm, 'sound' | 'alarmTone'>) => sound === 'silent' ? 'Sem som' : alarmTone?.title ?? 'Alerta padrão';
export const noticeText = (minutes?: number | null) => minutes == null ? 'Sem aviso' : minutes ? beforeText(minutes) : 'No horário';
export const visibilityText = { default: 'Padrão', private: 'Privado', public: 'Público' } as const;
export const colorText = (color: string) => !color ? 'Da agenda'
  : colorNames[colors.indexOf(color.toLowerCase())] ?? googleEventColors.find(item => item.color === color.toLowerCase())?.label ?? `Outra cor (${color})`;
/** A series of Google or of a file repeats by its own rule, unless the proposal gives it a new one: `replaced`. */
export function repeatText(entry: Entry, replaced = false) {
  if (entry.kind === 'alarm') return repeatLabel(entry);
  const rule = entry.icalSeries && !replaced ? seriesRepeat(entry) : entry;
  return rule ? repeatSummary(rule, entry.startDay) : 'Série recorrente';
}

const quoted = (text?: string) => text?.trim() ? ` "${text.trim()}"` : '';
export const alarmWhen = (entry: Entry, alarm: EventAlarm) => `${beforeText(alarm.alarmOffset ?? 0)}${entry.allDay ? `, às ${alarm.alarmTime}` : ''}`;
/** How an alarm rings: sound, vibration, snooze and the rest. */
export const ringTexts = (alarm: Pick<EventAlarm, 'sound' | 'alarmTone' | 'vibrate' | 'snooze' | 'ringMinutes' | 'rampSeconds' | 'alarmNoticeOffset'>) => [
  soundText(alarm), alarm.vibrate ? 'Vibra' : 'Não vibra', `Soneca ${alarmDuration(alarm.snooze)}`, `Toca por ${alarmDuration(alarm.ringMinutes ?? 5)}`,
  alarm.rampSeconds ? `Volume sobe em ${rampLabel(alarm.rampSeconds)}` : 'Volume cheio desde o início',
  alarm.alarmNoticeOffset == null ? 'Sem aviso' : `Aviso ${beforeText(alarm.alarmNoticeOffset)}`,
];
export const alarmText = (entry: Entry, alarm: EventAlarm) =>
  `${alarmWhen(entry, alarm)}${quoted(alarm.text)}${alarm.alarmEnabled === false ? ' desligado' : ''}`;

type Reading = { entry: Entry; calendar?: Calendar; now: DateTime; newRepeat?: boolean };
export const newRepeat = (before: Entry, after: Entry) => (['frequency', 'interval', 'weekdays', 'until'] as const)
  .some(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
const rings = ({ entry, calendar }: Reading) => entryAlerts(entry, calendar).alarm ? eventAlarms(entry) : [];
const yes = (value?: boolean) => value ? 'Sim' : 'Não';
const some = (value?: string) => value?.trim() ? value : '—';
type Field = [label: string, text: (reading: Reading) => string];

const eventTexts: Field[] = [
  ['Título', ({ entry }) => some(entry.title)],
  ['Início', ({ entry }) => dayText(entry.startDay)],
  ['Término', ({ entry }) => dayText(entry.endDay)],
  ['Hora inicial', ({ entry }) => entry.allDay ? '—' : entry.startTime],
  ['Hora final', ({ entry }) => entry.allDay ? '—' : entry.endTime],
  ['Dia inteiro', ({ entry }) => yes(entry.allDay)],
  ['Agenda', ({ calendar }) => calendar?.name ?? 'Sem agenda'],
  ['Local', ({ entry }) => some(entry.location)],
  ['Descrição', ({ entry }) => some(entry.description)],
  ['Participantes', ({ entry }) => some(entry.guests)],
  ['Link', ({ entry }) => some(entry.meeting)],
  ['Repetição', ({ entry, newRepeat }) => repeatText(entry, newRepeat)],
  ['Modalidade', ({ entry }) => attendanceFor(entry) === 'online' ? 'Online' : 'Presencial'],
  ['Cronograma', ({ entry }) => yes(entry.includeInTimeline)],
  ['Status', ({ entry }) => eventStatuses[eventStatus(entry)]],
  ['Disponibilidade', ({ entry }) => entry.busy ? 'Ocupado' : 'Livre'],
  ['Visibilidade', ({ entry }) => visibilityText[entry.visibility]],
  ['Cor', ({ entry }) => colorText(entry.color)],
  ['Notificar', ({ entry, calendar }) => entryAlerts(entry, calendar).notification
    ? (entry.offsets.length ? entry.offsets : [0]).map(beforeText).join(', ') : 'Sem notificação'],
  ['Despertadores', reading => rings(reading).map(alarm => alarmText(reading.entry, alarm)).join('; ') || 'Nenhum'],
];
const alarmTexts: Field[] = [
  ['Título', ({ entry }) => some(entry.title)],
  ['Início', ({ entry }) => dayText(entry.startDay)],
  ['Hora inicial', ({ entry }) => entry.startTime],
  ['Repetição', ({ entry }) => repeatText(entry)],
  ['Ligado', ({ entry }) => yes(entry.enabled)],
  ['Som', ({ entry }) => soundText(entry)],
  ['Vibrar', ({ entry }) => yes(entry.vibrate)],
  ['Soneca', ({ entry }) => alarmDuration(entry.snooze)],
  ['Toque', ({ entry }) => alarmDuration(entry.ringMinutes ?? 5)],
  ['Aumento gradual', ({ entry }) => rampLabel(entry.rampSeconds ?? 0)],
  ['Aviso', ({ entry }) => noticeText(entry.alarmNoticeOffset)],
  ['Pular o dia', ({ entry }) => skippedDays(entry.skipDay).map(dayText).join(', ') || 'Nenhum'],
  ['Grupo', ({ entry }) => entry.alarmGroup ?? 'Sem grupo'],
  ['Pausa', ({ entry, now }) => alarmPauseSummary(entry.alarmPause ?? undefined, entry.zone, now as DateTime<true>)],
];

/** "02/03/2027 às 10:00 → 11:00", with the last day when it is another one. */
export function whenText(saved: Entry) {
  const entry = onClock(saved);
  const lastDay = entry.startDay === entry.endDay ? '' : dayText(entry.endDay);
  if (entry.allDay) return `${dayText(entry.startDay)} · Dia inteiro${lastDay && ` até ${lastDay}`}`;
  return `${dayText(entry.startDay)} às ${entry.startTime}${entry.kind === 'alarm' ? '' : ` → ${lastDay && `${lastDay} às `}${entry.endTime}`}`;
}

const inWhen = ['Título', 'Início', 'Término', 'Hora inicial', 'Hora final', 'Dia inteiro', 'Despertadores'];
const unset = ['—', 'Nenhum', 'Sem grupo'];
const briefLabels = ['Agenda', 'Local', 'Repetição', 'Notificar', 'Despertador', 'Ligado'];
/** Everything else a record keeps, one line for each thing it says and for each alarm. */
export function detailRows(saved: Entry, calendars: Calendar[], now: DateTime, { brief, newRepeat }: { brief?: boolean; newRepeat?: boolean } = {}): [string, string][] {
  const reading: Reading = { entry: onClock(saved, now), calendar: calendars.find(item => item.id === saved.calendarId), now, newRepeat };
  const { entry } = reading;
  const next = entry.kind === 'alarm' ? nextAlarmTime(entry, now) : undefined;
  const rows: [string, string][] = [
    ...(entry.kind === 'away' ? [['Tipo', entry.awayDeclineNew ? `${labels.away} · Recusa novos convites` : labels.away] satisfies [string, string]] : []),
    ...(entry.kind === 'alarm' ? alarmTexts : eventTexts).flatMap(([label, text]): [string, string][] => {
      const said = inWhen.includes(label) ? '—' : text(reading);
      return unset.includes(said) ? [] : [[label, said]];
    }),
    ...(entry.kind === 'alarm' ? [] : rings(reading)).map((alarm): [string, string] => ['Despertador', [alarmText(entry, alarm),
      ...(brief ? [] : [...ringTexts(alarm), ...(alarm.alarmGroup ? [`Grupo ${alarm.alarmGroup}`] : []),
        ...(alarm.alarmPause ? [alarmPauseSummary(alarm.alarmPause, entry.zone, now as DateTime<true>)] : [])])].join(' · ')]),
    ...(next === undefined ? [] : [['Próximo toque', DateTime.fromMillis(next).toFormat("dd/MM 'às' HH:mm")] satisfies [string, string]]),
  ];
  return brief ? rows.filter(([label]) => briefLabels.includes(label)) : rows;
}

/** What an approval would change, field by field, as "Hora inicial: 15:00 → 16:00". */
export function describeChanges(stored: Entry, changed: Entry, { calendars, now }: { calendars: Calendar[]; now: DateTime }) {
  const read = (entry: Entry): Reading => ({ entry: onClock(entry, now), calendar: calendars.find(item => item.id === entry.calendarId), now });
  const [before, after] = [read(stored), { ...read(changed), newRepeat: newRepeat(stored, changed) }];
  const oneDay = [before, after].every(({ entry }) => entry.startDay === entry.endDay);
  const alarm = changed.kind === 'alarm';
  const line = (label: string, old: string, next: string) => old === next ? [] : [`${label}: ${old} → ${next}`];
  const changes = (alarm ? alarmTexts : eventTexts).flatMap(([label, text]) => {
    if (label === 'Término' && oneDay) return [];
    // A repeating alarm's start day is bookkeeping for its next ring, not something the user set.
    if (label === 'Início' && alarm && stored.frequency !== 'none' && changed.frequency !== 'none') return [];
    return line(label, text(before), text(after));
  });
  if (alarm || changes.some(change => change.startsWith('Despertadores: '))) return changes;
  const [old, next] = [rings(before), rings(after)];
  // The same alarms at the same times, ringing in another way.
  return [...changes, ...next.flatMap((item, index) => {
    if (!old[index]) return [];
    const [was, is] = [ringTexts(old[index]), ringTexts(item)];
    const differing = (texts: string[]) => texts.filter((_text, part) => was[part] !== is[part]).join(', ');
    return line(`Despertador ${alarmWhen(after.entry, item)}`, differing(was), differing(is));
  })];
}
