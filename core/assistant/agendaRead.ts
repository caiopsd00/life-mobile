import { DateTime } from 'luxon';
import { z } from 'zod';
import { calendarDefaults } from '../settings/creationDefaults';
import {
  alarmPauseFor, attendanceFor, calendarNotifies, canCreateIn, dayKey, entryAlerts, eventStatus, isTime, nextAlarmFiring, occurrences, occurrenceStatusKey, preferredCreationCalendar,
  repeats, type Calendar, type CreationDefaults, type Entry, type EventAlarm,
} from '../model';
import { entryEditBlock } from '../googleCalendar/rights';
import { guestEmails } from '../model/guests';
import { searchKey } from '../shared/text';
import { uiSlice } from '../shared/uiSlice';
import { day, optional, weekdayNames } from './fields';

/**
 * Read-only lookups the assistant can run without asking: the results go back to the model so it can answer
 * questions and find the exact records to change. Nothing here writes, and the model has no tool that sends
 * data anywhere else, so reading is equivalent to the user describing their agenda in the chat.
 */

const clock = z.string().refine(isTime, 'Informe um horário válido em HH:mm.');

export const searchFields = {
  text: optional(z.string().trim().describe('Palavras procuradas no título, local, descrição, agenda ou grupo. Todas precisam aparecer.')),
  kind: optional(z.enum(['event', 'alarm', 'all']).describe('event: compromissos; alarm: despertadores avulsos; all: ambos. Padrão all.')),
  fromDay: optional(day.describe('Primeiro dia da busca de compromissos. Padrão: hoje.')),
  toDay: optional(day.describe('Último dia da busca de compromissos, incluído. Padrão: 30 dias depois do início. Use o menor período que responda à pergunta.')),
  calendar: optional(z.string().trim().describe('Nome exato da agenda.')),
  timeFrom: optional(clock.describe('Somente registros que começam neste horário ou depois.')),
  timeTo: optional(clock.describe('Somente registros que começam neste horário ou antes.')),
  weekday: optional(z.number().int().min(1).max(7).describe('Dia ISO: 1 segunda … 7 domingo. Para despertadores, os que tocam nesse dia.')),
  enabled: optional(z.boolean().describe('Despertadores ligados (true) ou desligados (false).')),
  status: optional(z.enum(['pending', 'inProgress', 'done'])),
  recurring: optional(z.boolean().describe('Somente registros que se repetem (true) ou únicos (false).')),
  withAlarm: optional(z.boolean().describe('Compromissos que tocam como despertador (true) ou não (false).')),
  withGuests: optional(z.boolean().describe('Compromissos com outros participantes além do usuário (true) ou sem nenhum (false). Salas de reunião não contam.')),
  guestDomain: optional(z.string().trim().min(1).describe('Somente compromissos com pelo menos um participante deste domínio de e-mail, sem contar o usuário. Ex.: empresa.com.')),
  withDescription: optional(z.boolean().describe('Inclui a descrição completa dos compromissos. Peça só quando precisar dela; sem isso, a descrição vem apenas quando o texto buscado aparece nela.')),
  limit: optional(z.number().int().min(1).describe('Resultados por página. Padrão 50. Peça mais só se for usar todos.')),
  offset: optional(z.number().int().min(0).describe('Quantos resultados pular, para ler a página seguinte. Padrão 0.')),
};
export const freeTimeFields = {
  fromDay: day, toDay: day,
  minMinutes: optional(z.number().int().min(5).max(24 * 60).describe('Duração mínima do intervalo livre. Padrão 30.')),
  dayStart: optional(clock.describe('Início do horário considerado em cada dia. Padrão 08:00.')),
  dayEnd: optional(clock.describe('Fim do horário considerado em cada dia. Padrão 20:00.')),
  calendars: optional(z.array(z.string().trim()).describe('Agendas que ocupam o tempo. Padrão: todas as visíveis.')),
};
const searchObject = z.strictObject(searchFields);
const freeObject = z.strictObject(freeTimeFields);
export type SearchInput = z.infer<typeof searchObject>;
export type FreeTimeInput = z.infer<typeof freeObject>;

const words = (text?: string | null) => text ? searchKey(text).split(/\s+/).filter(Boolean) : [];
const matchesWords = (terms: string[], haystack: string[]) => {
  if (!terms.length) return true;
  const text = searchKey(haystack.filter(Boolean).join(' '));
  return terms.every(term => text.includes(term));
};
export function searchRange(input: Pick<SearchInput, 'fromDay' | 'toDay'>, now: DateTime) {
  const from = input.fromDay ?? dayKey(now);
  const to = input.toDay ?? dayKey(DateTime.fromISO(from).plus({ days: 30 }));
  const span = DateTime.fromISO(to).diff(DateTime.fromISO(from), 'days').days;
  if (span < 0) throw new Error('O fim da busca precisa ser igual ou posterior ao início.');
  return { from, to };
}

/** Agendas and the user's defaults, so the model picks real names and knows where things go. */
export function describeCalendars(calendars: Calendar[], defaults: CreationDefaults) {
  const newCommitment = ({ event }: CreationDefaults) => ({ durationMinutes: event.duration, notify: event.notify, notificationOffsets: event.offsets,
    wake: event.wake, alarmOffset: event.alarmOffset, includeInTimeline: event.timeline });
  return {
    calendars: calendars.map(calendar => ({
      name: calendar.name,
      origin: calendar.googleSource ? 'google' : calendar.imported ? 'importada' : 'local',
      receivesNewCommitments: canCreateIn(calendar),
      ...(calendar.googleSource && canCreateIn(calendar) ? { sendsToGoogle: true } : {}),
      ...(calendar.preferred ? { preferred: true } : {}),
      ...(calendar.outOfOffice ? { outOfOffice: true } : {}),
      ...(!calendarNotifies(calendar) ? { notificationsOff: true } : {}),
      ...(!calendar.visible ? { hidden: true } : {}),
      ...(calendarDefaults(defaults, calendar) !== defaults ? { newCommitment: newCommitment(calendarDefaults(defaults, calendar)) } : {}),
    })),
    preferredForNew: preferredCreationCalendar(calendars)?.name ?? null,
    defaults: {
      newCommitment: newCommitment(defaults),
      newAlarm: { sound: defaults.alarm.sound, vibrate: defaults.alarm.vibrate, snooze: defaults.alarm.snooze,
        ringMinutes: defaults.alarm.ringMinutes, rampSeconds: defaults.alarm.rampSeconds ?? 0, alarmNoticeOffset: defaults.alarm.alarmNoticeOffset },
    },
  };
}

type Lookup = { events: Entry[]; alarms: Entry[]; calendars: Calendar[] };

/**
 * The other people of a commitment, never the user nor meeting rooms: Google's guests and the e-mails typed in the Life.
 * The user is Google's "self" guest, or the address of the agenda's own Google account.
 */
function otherGuests(entry: Entry, calendar?: Calendar) {
  const own = calendar?.googleSource?.includes('@') ? calendar.googleSource.toLowerCase() : undefined;
  const google = (entry.googleDetails?.attendees ?? []).flatMap(item => item.email && !item.self && !item.resource ? [item.email] : []);
  return [...new Set([...google, ...guestEmails(entry.guests ?? '')].map(email => email.trim().toLowerCase()))].filter(email => email !== own);
}
/** What the assistant learns about the other people: how many and their e-mail domains, never the addresses. */
const guestSummary = (emails: string[]) => ({ count: emails.length, domains: [...new Set(emails.map(email => email.split('@')[1]))].sort() });
/** An alarm of a commitment, in the fields update_events takes back. */
const alarmSummary = (alarm: EventAlarm) => ({ offset: alarm.alarmOffset ?? null, time: alarm.alarmTime, text: alarm.text ?? null,
  enabled: alarm.alarmEnabled !== false, sound: alarm.sound, vibrate: alarm.vibrate, snooze: alarm.snooze, ringMinutes: alarm.ringMinutes ?? null,
  rampSeconds: alarm.rampSeconds ?? 0, noticeOffset: alarm.alarmNoticeOffset ?? null });
const domainOf = (text: string) => text.trim().toLowerCase().replace(/^.*@/, '');

/** What the user must do elsewhere to change a Google event, so the model neither refuses nor promises what the Life does not do. */
function googleNote(entry: Entry, calendar?: Calendar) {
  if (entry.googlePending) return 'aguardando envio ao Google';
  if (!entry.googleSource) return undefined;
  if (!calendar?.googleWritable || entryEditBlock(entry, calendar)) return 'título e horário mudam só no Google Agenda';
  return entry.icalSeries ? 'um dia só da série muda com edit_event ou sai com delete_event; data, horário e repetição da série toda mudam só na Agenda do Life' : undefined;
}

export async function searchAgenda(input: SearchInput, data: Lookup, now: DateTime) {
  const kind = input.kind ?? 'all';
  const limit = input.limit ?? 50;
  const offset = input.offset ?? 0;
  const terms = words(input.text);
  const byId = new Map(data.calendars.map(calendar => [calendar.id, calendar]));
  const calendarFilter = input.calendar ? searchKey(input.calendar) : undefined;
  const inTime = (time: string) => (!input.timeFrom || time >= input.timeFrom) && (!input.timeTo || time <= input.timeTo);
  const results: Record<string, unknown>[] = [];

  if (kind !== 'alarm') {
    const { from, to } = searchRange(input, now);
    const start = DateTime.fromISO(from);
    const end = DateTime.fromISO(to).plus({ days: 1 });
    const found: { at: string; item: Record<string, unknown> }[] = [];
    const slice = uiSlice();
    for (const entry of data.events) {
      if (slice.due()) await slice.pause();
      if (entry.kind === 'alarm') continue;
      const calendar = entry.calendarId ? byId.get(entry.calendarId) : undefined;
      if (calendarFilter && searchKey(calendar?.name ?? '') !== calendarFilter) continue;
      if (input.recurring != null && repeats(entry) !== input.recurring) continue;
      const alerts = entryAlerts(entry, calendar);
      if (input.withAlarm != null && alerts.alarm !== input.withAlarm) continue;
      if (!matchesWords(terms, [entry.title, entry.location, entry.description, calendar?.name ?? ''])) continue;
      const guests = otherGuests(entry, calendar);
      if (input.withGuests != null && (guests.length > 0) !== input.withGuests) continue;
      if (input.guestDomain && !guests.some(email => email.endsWith(`@${domainOf(input.guestDomain!)}`))) continue;
      const google = googleNote(entry, calendar);
      for (const occurrence of occurrences(entry, start, end)) {
        const startAt = occurrence.start.setZone(now.zone);
        // The day goes with the time: both as the phone shows them, whatever the event's own zone.
        const at = entry.allDay ? occurrence.day : dayKey(startAt);
        const startTime = entry.allDay ? '00:00' : startAt.toFormat('HH:mm');
        if (!entry.allDay && !inTime(startTime)) continue;
        if ((input.timeFrom || input.timeTo) && entry.allDay) continue;
        if (input.weekday && startAt.weekday !== input.weekday) continue;
        const status = eventStatus(entry, occurrenceStatusKey(occurrence));
        if (input.status && status !== input.status) continue;
        const endAt = occurrence.end.setZone(now.zone);
        found.push({ at: `${at}T${startTime}`, item: {
          id: entry.id, kind: entry.kind === 'away' ? 'outOfOffice' : 'event', title: entry.title,
          day: at, ...(entry.allDay ? { allDay: true, endDay: dayKey(endAt.minus({ days: 1 })) } : {
            start: startTime, end: endAt.toFormat('HH:mm'), ...(dayKey(endAt) !== at ? { endDay: dayKey(endAt) } : {}) }),
          calendar: calendar?.name ?? null,
          ...(entry.location ? { location: entry.location } : {}),
          ...(entry.description && (input.withDescription || (terms.length && matchesWords(terms, [entry.description]))) ? { description: entry.description } : {}),
          ...(repeats(entry) ? { recurring: true } : {}), ...(entry.icalParentId ? { seriesId: entry.icalParentId } : {}),
          ...(status !== 'pending' ? { status } : {}),
          alerts: { notify: alerts.notification, wake: alerts.alarm },
          ...(guests.length ? { guests: guestSummary(guests) } : {}),
          ...(entry.alarms?.length ? { alarms: entry.alarms.map(alarmSummary) } : {}),
          online: attendanceFor(entry) === 'online',
          ...(google ? { google } : {}),
        } });
      }
    }
    found.sort((a, b) => a.at.localeCompare(b.at));
    results.push(...found.map(found => found.item));
  }

  if (kind !== 'event') {
    const found: Record<string, unknown>[] = [];
    for (const alarm of data.alarms) {
      if (alarm.kind !== 'alarm') continue;
      if (input.enabled != null && alarm.enabled !== input.enabled) continue;
      if (!inTime(alarm.startTime)) continue;
      const days = alarm.frequency === 'none' ? [] : alarm.frequency === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : alarm.weekdays;
      if (input.weekday && !(days.length ? days.includes(input.weekday) : DateTime.fromISO(alarm.startDay).weekday === input.weekday)) continue;
      if (input.recurring != null && (days.length > 0) !== input.recurring) continue;
      if (!matchesWords(terms, [alarm.title, alarm.alarmGroup ?? ''])) continue;
      const next = alarm.enabled ? nextAlarmFiring(alarm, now) : undefined;
      const pause = alarmPauseFor(alarm);
      found.push({
        id: alarm.id, kind: 'alarm', title: alarm.title, time: alarm.startTime, enabled: alarm.enabled,
        repeat: days.length ? days.map(value => weekdayNames[value]).join(',') : `uma vez em ${alarm.startDay}`,
        ...(next ? { nextRing: DateTime.fromMillis(next.at).setZone(now.zone).toFormat("yyyy-MM-dd'T'HH:mm") } : {}),
        ...(alarm.alarmGroup ? { group: alarm.alarmGroup } : {}),
        ...(pause && (pause.startDay || pause.endDay) ? { paused: pause } : {}),
        sound: alarm.sound, vibrate: alarm.vibrate, snooze: alarm.snooze, ringMinutes: alarm.ringMinutes ?? null,
        rampSeconds: alarm.rampSeconds ?? 0,
      });
    }
    found.sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.title).localeCompare(String(b.title)));
    results.push(...found);
  }
  // Pages hold whole records: compromissos first, by date, then despertadores, by time.
  const page = results.slice(offset, offset + limit);
  const next = offset + page.length;
  return { total: results.length, offset, shown: page.length,
    ...(next < results.length ? { nextOffset: next, note: `Há mais ${results.length - next} resultado(s). Repita a mesma busca com offset ${next} só se precisar deles.` } : {}),
    results: page };
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Out of office blocks the whole day; alarms, other all-day items and "free" events do not take time. */
export const takesTime = (entry: Entry) => entry.kind !== 'alarm' && entry.busy !== false && (!entry.allDay || entry.kind === 'away');

/** Free intervals between busy commitments, within the working hours of each day. */
export function freeTime(input: FreeTimeInput, data: Pick<Lookup, 'events' | 'calendars'>, now: DateTime) {
  const { from, to } = searchRange(input, now);
  const minimum = input.minMinutes ?? 30;
  const dayStart = minutesOf(input.dayStart ?? '08:00');
  const dayEnd = minutesOf(input.dayEnd ?? '20:00');
  if (dayEnd <= dayStart) throw new Error('O fim do horário precisa ser depois do início.');
  const names = input.calendars?.map(searchKey);
  const counted = new Set(data.calendars.filter(calendar => names ? names.includes(searchKey(calendar.name)) : calendar.visible).map(calendar => calendar.id));
  const busy = new Map<string, [number, number][]>();
  const start = DateTime.fromISO(from);
  const end = DateTime.fromISO(to).plus({ days: 1 });
  for (const entry of data.events) {
    if (!takesTime(entry) || !entry.calendarId || !counted.has(entry.calendarId)) continue;
    for (const occurrence of occurrences(entry, start, end)) {
      let cursor = occurrence.start.setZone(now.zone);
      const stop = occurrence.end.setZone(now.zone);
      while (+cursor < +stop) {
        const key = dayKey(cursor);
        const dayEndAt = cursor.startOf('day').plus({ days: 1 });
        const until = +stop < +dayEndAt ? stop : dayEndAt;
        const list = busy.get(key) ?? [];
        list.push([cursor.hour * 60 + cursor.minute, +until === +dayEndAt ? 24 * 60 : until.hour * 60 + until.minute]);
        busy.set(key, list);
        cursor = until;
      }
    }
  }
  const days: { day: string; weekday: string; free: string[] }[] = [];
  for (let cursor = start; +cursor < +end; cursor = cursor.plus({ days: 1 })) {
    const key = dayKey(cursor);
    const isToday = key === dayKey(now);
    let open = Math.max(dayStart, isToday ? now.hour * 60 + now.minute : dayStart);
    if (key < dayKey(now)) continue;
    const free: string[] = [];
    for (const [busyStart, busyEnd] of (busy.get(key) ?? []).sort((a, b) => a[0] - b[0])) {
      const until = Math.min(busyStart, dayEnd);
      if (until - open >= minimum) free.push(`${timeOf(open)}-${timeOf(until)}`);
      open = Math.max(open, busyEnd);
    }
    if (dayEnd - open >= minimum) free.push(`${timeOf(open)}-${timeOf(dayEnd)}`);
    days.push({ day: key, weekday: weekdayNames[cursor.weekday], free });
  }
  return { minMinutes: minimum, window: `${timeOf(dayStart)}-${timeOf(dayEnd)}`, days };
}
