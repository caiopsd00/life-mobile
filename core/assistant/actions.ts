import { DateTime } from 'luxon';
import { z } from 'zod';
import {
  attendanceFor, changeEntryAlert, dayKey, defaultAlarmAdvance, defaultAlarmNotice, freshEntry, isTime, maxAlarmAdvance, maxNotificationAdvance,
  maxRampSeconds, maxSnooze, newEventAlarm, occurrences, occurrenceStatusKey, onClock, sameDays, scheduleStandaloneAlarm, skipAlsoDay, validateEntry, withCountedUntil,
  type Calendar, type Entry, type EventAlarm, type Occurrence,
} from '../model';
import { saveAlarmEdits } from '../alarms/alarmEdits';
import { isWorkspaceAccount } from '../googleCalendar/create';
import { civil, dayDiff } from '../model/dates';
import { guestEmails, isGuestEmail } from '../model/guests';
import { occurrenceDraft, partStart, recurringOccurrence, type RecurringScope } from '../model/recurringEvents';
import { searchKey } from '../shared/text';
import { dayText } from './entryText';
import { day, optional } from './fields';
import { sendsToGoogle, withGoogleDayNotices } from './googleRules';
import type { RecordChange } from '../storage';

const clock = z.string().refine(isTime, 'Informe um horário válido em HH:mm.');
const title = z.string().trim().min(1).max(140);
const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const selectorFields = {
  targetTitle: optional(title.describe('Nome do registro existente.')),
  targetDay: optional(day.describe('Data do registro ou da ocorrência existente.')),
  throughDay: optional(day.describe('Último dia da consulta, incluído. Somente para visualizar.')),
  targetTime: optional(clock.describe('Hora inicial do registro existente.')),
  targetCalendar: optional(z.string().trim().min(1).describe('Nome da agenda de origem, se informado.')),
};
export const eventFields = {
  title: optional(title), startDay: optional(day), endDay: optional(day), startTime: optional(clock), endTime: optional(clock),
  durationMinutes: optional(int(1, 10_080).describe('Duração em minutos, alternativa ao horário de término.')),
  allDay: optional(z.boolean()), calendar: optional(z.string().trim().min(1).describe('Nome da agenda de destino.')),
  location: optional(z.string().trim()), description: optional(z.string().trim()),
  guests: optional(z.string().trim().describe('E-mails informados, separados por vírgula. Cadastro local.')),
  meeting: optional(z.union([z.literal(''), z.url({ protocol: /^https?$/ })])),
  frequency: optional(z.enum(['none', 'daily', 'weekly', 'monthly', 'yearly'])),
  interval: optional(int(1, 365)), weekdays: optional(z.array(int(1, 7)).max(7).describe('Dias ISO, 1 segunda e 7 domingo.')),
  until: optional(z.union([z.literal(''), day]).describe('Último dia da recorrência; string vazia remove o limite.')),
  attendance: optional(z.enum(['inPerson', 'online'])), includeInTimeline: optional(z.boolean()),
  status: optional(z.enum(['pending', 'inProgress', 'done'])), busy: optional(z.boolean()),
  visibility: optional(z.enum(['default', 'private', 'public'])), color: optional(z.string().regex(/^(#[a-f0-9]{6})?$/i)),
  notificationOffsets: optional(z.array(int(0, maxNotificationAdvance)).max(8).describe('Minutos antes. [] desativa notificações.')),
  wake: optional(z.boolean().describe('Ativa ou desativa o despertador ligado ao compromisso.')),
  alarmOffset: optional(int(0, maxAlarmAdvance).describe('Antecedência do despertador em minutos.')),
};
export const alarmFields = {
  title: optional(title), startDay: optional(day), startTime: optional(clock), enabled: optional(z.boolean()),
  weekdays: optional(z.array(int(1, 7)).max(7).describe('Dias ISO, 1 segunda e 7 domingo. [] significa tocar uma vez.')),
  sound: optional(z.enum(['default', 'silent'])), vibrate: optional(z.boolean()), snooze: optional(int(1, maxSnooze)),
  ringMinutes: optional(int(1, 1439)),
  alarmNoticeOffset: optional(int(-1, maxAlarmAdvance).describe('Minutos de aviso antes do toque. -1 desativa esse aviso.')),
  skipDay: optional(z.union([z.literal(''), day])),
};
/** One alarm of a commitment, as update_events sets the whole list. */
const eventAlarmFields = {
  offset: int(0, maxAlarmAdvance).describe('Minutos antes do início do compromisso.'),
  time: optional(clock.describe('Só em compromissos de dia inteiro: horário do toque.')),
  text: optional(z.string().trim().max(140).describe('Texto mostrado no toque.')),
  enabled: optional(z.boolean().describe('false deixa este despertador desligado.')),
  sound: optional(z.enum(['default', 'silent'])), vibrate: optional(z.boolean()), snooze: optional(int(1, maxSnooze)),
  ringMinutes: optional(int(1, 1439)), rampSeconds: optional(int(0, maxRampSeconds).describe('Aumento gradual do volume, em segundos.')),
  noticeOffset: optional(int(-1, maxAlarmAdvance).describe('Minutos de aviso antes do toque. -1 desativa esse aviso.')),
  copyFrom: optional(z.string().min(1).describe('Id de um despertador avulso de search. Copia o nome (como texto), o som e o toque escolhido, a vibração, a soneca, o tempo de toque, o aumento gradual e o aviso. Os campos informados aqui prevalecem.')),
};
export const eventAlarmsField = optional(z.array(z.strictObject(eventAlarmFields)).max(10)
  .describe('Lista completa dos despertadores do compromisso, que substitui a atual e liga o despertar. [] desliga o despertar. null preserva. Campos null usam os padrões do usuário.'));
export type EventAlarmInput = z.infer<z.ZodObject<typeof eventAlarmFields>>;

/**
 * A commitment with exactly these alarms. An alarm at an offset the commitment already had keeps its identity, so what
 * the phone scheduled for it carries over; a standalone alarm named in copyFrom lends its settings.
 */
export function withEventAlarms(entry: Entry, list: EventAlarmInput[], options: {
  calendar?: Calendar; defaults: Partial<EventAlarm>; newId: () => string; source: (id: string) => Entry | undefined;
}) {
  if (!list.length) return changeEntryAlert(entry, options.calendar, 'alarm', false);
  const current = entry.alarms ?? [];
  const alarms = list.map(({ offset, time, text, enabled, sound, vibrate, snooze, ringMinutes, rampSeconds, noticeOffset, copyFrom }, index) => {
    const lent = copyFrom ? options.source(copyFrom) : undefined;
    if (copyFrom && lent?.kind !== 'alarm') invalid(`Não encontrei o despertador avulso ${copyFrom}. Busque de novo.`);
    if (time != null && !entry.allDay) invalid('O horário do despertador só vale em compromissos de dia inteiro; use offset.');
    const kept = current.find(alarm => alarm.alarmOffset === offset && !list.slice(0, index).some(item => item.offset === offset));
    const copied: Partial<EventAlarm> = lent ? { text: lent.title, sound: lent.sound, alarmTone: lent.alarmTone, vibrate: lent.vibrate,
      snooze: lent.snooze, ringMinutes: lent.ringMinutes, rampSeconds: lent.rampSeconds, alarmNoticeOffset: lent.alarmNoticeOffset } : {};
    const chosen = Object.fromEntries(Object.entries({ alarmTime: time, text, alarmEnabled: enabled, sound, vibrate, snooze, ringMinutes, rampSeconds,
      alarmNoticeOffset: noticeOffset === -1 ? null : noticeOffset }).filter(([, value]) => value != null));
    return { ...newEventAlarm(kept?.id ?? options.newId(), { ...options.defaults, alarmTime: entry.alarmTime }), ...copied, ...chosen,
      alarmOffset: offset } as EventAlarm;
  });
  return { ...changeEntryAlert(entry, options.calendar, 'alarm', true), alarms, alarmOffset: alarms[0].alarmOffset };
}

export const scopeField = optional(z.enum(['this', 'following', 'all']));
const eventObject = z.strictObject(eventFields);
const alarmObject = z.strictObject(alarmFields);
const selectorObject = z.strictObject(selectorFields);
type EventFields = z.infer<typeof eventObject>;
type AlarmFields = z.infer<typeof alarmObject>;
export type Fields = EventFields & AlarmFields;
export type Selector = z.infer<typeof selectorObject>;
export type Category = 'event' | 'alarm';
export type Operation = 'create' | 'edit' | 'delete' | 'view';
export type ActionSpec = { kind: Category; operation: Operation; selector: Selector; changes?: Fields; scope?: RecurringScope; entry?: Entry };
export type ActionResult = { message: string; entries?: Entry[]; hasMore?: boolean; toGoogle?: boolean };
export type AssistantAction = ActionSpec & { state: 'pending' | 'confirmed' | 'denied' | 'undone'; result?: ActionResult;
  /** What the approval changed, while it can be undone. */
  undo?: RecordChange[] };
export type Target = { entry: Entry; detail: Entry; revision: number; occurrenceDay?: string; occurrenceKey?: string; day: string; time: string; calendar?: string };
export type ProposalEdit = { entry: Entry; keepImportedRepeat: boolean };
/** A proposal as the user left it in the editor, for the record and the occurrences it was made for. */
export type DraftReview = { target: string; edit: ProposalEdit; targetId?: string; scope?: RecurringScope };
export type Approval = { calendarId?: string; targetId?: string; targetRevision?: number; parentRevision?: number;
  scope?: RecurringScope; occurrenceDay?: string; occurrenceKey?: string; editSnapshot?: string; edited?: ProposalEdit;
  /** Whether Google e-mails the guests about it. */
  notify?: boolean };

export class ActionValidation extends Error {
  readonly missing: string[];
  readonly code: 'MISSING_FIELDS' | 'INVALID_INPUT' | 'INVALID_ACTION';
  constructor(message: string, missing: string[] = [],
    code: ActionValidation['code'] = missing.length ? 'MISSING_FIELDS' : 'INVALID_ACTION') {
    super(message);
    this.missing = missing;
    this.code = code;
  }
}

/** The message for input a schema refused: it names the fields, never their values. */
export function invalidInputMessage(issues: readonly { path: readonly PropertyKey[] }[]) {
  const fields = [...new Set(issues.map(issue => issue.path.filter(part => typeof part === 'string').pop()).filter(Boolean))];
  return fields.length ? `Valores inválidos nos campos: ${fields.join(', ')}.` : 'Os dados não seguem o formato esperado.';
}

export const categoryLabel = { event: 'compromisso', alarm: 'despertador' };
export const operationLabel = { create: 'Criar', edit: 'Editar', delete: 'Excluir', view: 'Visualizar' };

export function presentSelection(selector: Selector) {
  return [selector.targetTitle, selector.targetDay && (selector.throughDay && selector.throughDay !== selector.targetDay
    ? `${dayText(selector.targetDay)} a ${dayText(selector.throughDay)}` : dayText(selector.targetDay)), selector.targetTime, selector.targetCalendar].filter(Boolean).join(' · ');
}

function subset<T extends z.ZodRawShape>(shape: T, input: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(shape).map(key => [key, input[key]]).filter(([, value]) => value != null));
}

const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const zero = '00:00';
const invalid = (text: string): never => { throw new ActionValidation(text); };

export function validateActionEntry(entry: Entry) {
  const issue = validateEntry(entry);
  if (issue) invalid(issue);
  if (!entry.allDay) {
    const times = entry.kind === 'alarm' ? [[entry.startDay, entry.startTime]] :
      [[entry.startDay, entry.startTime], [entry.endDay, entry.endTime]];
    for (const [date, time] of times) {
      if (DateTime.fromISO(`${date}T${time}`, { zone: entry.zone }).toFormat("yyyy-MM-dd'T'HH:mm") !== `${date}T${time}`) {
        invalid('Esse horário não existe no fuso do compromisso. Informe outro horário.');
      }
    }
  }
  return entry;
}

/** One occurrence alone goes to any day: where its series ends, or the week of the month it repeats on, does not limit it. */
export const withoutLimits = (entry: Entry): Entry => ({ ...entry, until: '', monthlyWeek: undefined });

/** The proposal as the user left it in the editor. */
export function reviewedProposal(base: Entry, edited?: ProposalEdit, occurrenceOnly = false) {
  if (!edited) return base;
  const { entry } = edited;
  if (entry.id !== base.id || entry.kind !== base.kind || entry.googleSource || entry.googlePending) {
    invalid('O registro da proposta mudou. Abra a edição novamente.');
  }
  if (entry.guests && guestEmails(entry.guests).some(email => !isGuestEmail(email))) {
    invalid('Informe e-mails válidos para os participantes.');
  }
  const next = { ...entry, includeInTimeline: attendanceFor(entry) === 'online' ? false : entry.includeInTimeline };
  validateActionEntry(occurrenceOnly ? withoutLimits(next) : next);
  return next;
}

/** A commitment with the changes asked for. Their day and time are the phone's; the commitment keeps its own zone. */
export function patchEvent(stored: Entry, fields: Fields, now: DateTime, calendar?: Calendar) {
  const { title, startDay, endDay, startTime, endTime, durationMinutes, allDay, location, description, guests, meeting,
    frequency, interval, weekdays, until, attendance, includeInTimeline, status, busy, visibility, color,
    notificationOffsets, wake, alarmOffset } = fields;
  const original: Entry = { ...onClock(stored, now), zone: now.zoneName ?? 'UTC' };
  let next = { ...original };
  for (const [key, value] of Object.entries({ title, location, description, guests, meeting, frequency, interval, until,
    attendance, includeInTimeline, status, busy, visibility, color })) {
    if (value != null) Object.assign(next, { [key]: value });
  }
  if (guests && guestEmails(guests).some(email => !isGuestEmail(email))) invalid('Informe e-mails válidos para os participantes.');
  if (weekdays) {
    next.weekdays = unique(weekdays);
    if (weekdays.length && frequency == null) next.frequency = 'weekly';
  }
  if (wake === false && alarmOffset != null) invalid('Escolha desativar o despertador ou ajustar a antecedência.');
  const wasAllDay = original.allDay;
  if (wasAllDay && allDay === false && !startTime) invalid('Informe a hora inicial ao converter para um compromisso com horário.');
  next.allDay = allDay ?? next.allDay;
  next.startDay = startDay ?? next.startDay;
  next.startTime = next.allDay ? zero : startTime ?? next.startTime;
  if (next.allDay && (startTime != null || endTime != null || durationMinutes != null)) invalid('Escolha dia inteiro ou informe um intervalo com horários.');
  if (durationMinutes != null && (endDay != null || endTime != null)) invalid('Informe o término ou a duração, apenas uma opção.');
  if (next.allDay) {
    const span = DateTime.fromISO(original.endDay).diff(DateTime.fromISO(original.startDay), 'days').days;
    next.endDay = endDay ?? dayKey(DateTime.fromISO(next.startDay).plus({ days: wasAllDay ? Math.max(0, span) : 0 }));
    next.endTime = zero;
  } else if (startDay != null || startTime != null || endDay != null || endTime != null || durationMinutes != null || wasAllDay) {
    const oldStart = DateTime.fromISO(`${original.startDay}T${original.startTime}`, { zone: original.zone });
    const oldEnd = DateTime.fromISO(`${original.endDay}T${original.endTime}`, { zone: original.zone });
    const start = DateTime.fromISO(`${next.startDay}T${next.startTime}`, { zone: next.zone });
    const span = !wasAllDay && +oldEnd > +oldStart ? +oldEnd - +oldStart : 3_600_000;
    const computed = durationMinutes != null ? start.plus({ minutes: durationMinutes }) : start.plus({ milliseconds: span });
    next.endDay = endDay ?? (endTime != null ? next.startDay : dayKey(computed));
    next.endTime = endTime ?? computed.toFormat('HH:mm');
  }
  if (wake != null) next = changeEntryAlert(next, calendar, 'alarm', wake);
  if (alarmOffset != null) {
    if (next.alarms?.length && next.alarms.length > 1) invalid('Este compromisso tem vários despertadores. Ajuste a antecedência pelo editor do Life.');
    next = { ...changeEntryAlert(next, calendar, 'alarm', true), alarmOffset,
      ...(next.alarms?.length ? { alarms: next.alarms.map(alarm => ({ ...alarm, alarmOffset })) } : {}) };
    next = saveAlarmEdits(original, next, now);
  }
  if (notificationOffsets) next = { ...changeEntryAlert(next, calendar, 'notification', notificationOffsets.length > 0), offsets: unique(notificationOffsets),
    // As in the editor: an agenda that takes no changes keeps them in the Life, where the next sync would undo them.
    ...(stored.googleSource ? { googleAlertOverride: !calendar?.googleWritable } : {}) };
  if (attendanceFor(next) === 'online') {
    if (includeInTimeline === true) invalid('O Cronograma aceita apenas compromissos presenciais.');
    next.includeInTimeline = false;
  }
  if (until != null) next.count = undefined;
  next = validateActionEntry(next);
  // A series that ends after a number of times goes on ending after them with a new repetition.
  if ([frequency, interval, weekdays].some(value => value != null)) next = withCountedUntil(next);
  const retimed = [startDay, endDay, startTime, endTime, durationMinutes, allDay].some(value => value != null);
  const own = next.allDay ? { ...next, zone: stored.zone } : retimed ? onClock(next, now.setZone(stored.zone))
    : { ...next, zone: stored.zone, startDay: stored.startDay, startTime: stored.startTime, endDay: stored.endDay, endTime: stored.endTime };
  // The days of a new repetition are the phone's: read in a zone where it starts on another day, they would be others.
  const repeated = next.frequency !== 'none' && (frequency != null || weekdays != null);
  return wasAllDay && !next.allDay || repeated && own.startDay !== next.startDay ? next : own;
}

export function patchAlarm(original: Entry, fields: Fields, now: DateTime, creating = false) {
  const { title, startDay, startTime, weekdays, enabled, vibrate, sound, snooze, ringMinutes, alarmNoticeOffset, skipDay } = fields;
  let next = { ...original };
  for (const [key, value] of Object.entries({ title, startTime, enabled, vibrate, sound, snooze, ringMinutes })) {
    if (value != null) Object.assign(next, { [key]: value });
  }
  if (sound != null) next.alarmTone = undefined;
  if (alarmNoticeOffset != null) next.alarmNoticeOffset = alarmNoticeOffset === -1 ? null : alarmNoticeOffset;
  if (weekdays) { next.weekdays = unique(weekdays); next.frequency = weekdays.length ? 'weekly' : 'none'; }
  next.alarmTime = next.startTime;
  // Changed, it is on again, as in the Life's own screens, unless he asked for it off.
  if (!creating && enabled !== false) next = saveAlarmEdits(original, next, now);
  if (skipDay != null) next.skipDay = skipDay && skipAlsoDay(next.skipDay, skipDay, dayKey(now.setZone(original.zone)));
  if (startDay != null) {
    const date = DateTime.fromISO(`${startDay}T${next.startTime}`, { zone: next.zone });
    if (+date <= +now) invalid('Informe uma data e um horário futuros para o despertador.');
    if (next.weekdays.length && !next.weekdays.includes(date.weekday)) invalid('A data inicial precisa cair em um dos dias de repetição.');
    next.startDay = startDay;
    next.endDay = startDay;
  } else if (creating || startTime != null || weekdays != null || enabled === true && !original.enabled) {
    return validateActionEntry(scheduleStandaloneAlarm(next, now));
  }
  return validateActionEntry(next);
}

export function makeAction(kind: Category, operation: Operation, input: Record<string, unknown>, id: string, now: DateTime): ActionSpec {
  const selector = subset(selectorFields, input) as Selector;
  const changes = subset(kind === 'event' ? eventFields : alarmFields, input) as Fields;
  const scope = input.recurrenceScope as RecurringScope | undefined;
  if (operation !== 'create') {
    const missing: string[] = [];
    if (!selector.targetDay && !selector.targetTitle && !(operation === 'view' && kind === 'alarm')) missing.push('nome ou data do registro');
    if (operation !== 'view' && selector.throughDay) invalid('Escolha apenas um registro para editar ou excluir.');
    if (operation === 'edit' && !Object.keys(changes).length) missing.push('o que deve mudar');
    if (missing.length) throw new ActionValidation('Informe ' + missing.join(' e ') + '.', missing);
    if (selector.throughDay && !selector.targetDay) invalid('Informe a data inicial da consulta.');
    if (selector.throughDay && selector.targetDay) {
      const span = DateTime.fromISO(selector.throughDay).diff(DateTime.fromISO(selector.targetDay), 'days').days;
      if (span < 0) invalid('Informe um período com término posterior ou igual ao início.');
    }
    return { kind, operation, selector, ...(operation === 'edit' ? { changes } : {}), ...(scope ? { scope } : {}) };
  }
  const missing: string[] = [];
  if (kind === 'event') {
    if (!changes.title) missing.push('título');
    if (!changes.startDay) missing.push('data do compromisso');
  }
  if ((kind === 'alarm' || !changes.allDay) && !changes.startTime) missing.push('horário inicial');
  if (missing.length) throw new ActionValidation('Informe ' + missing.join(', ') + '.', missing);
  const zone = now.zoneName ?? 'UTC';
  const date = changes.startDay ?? dayKey(now);
  const startTime = changes.startTime ?? zero;
  const end = DateTime.fromISO(`${date}T${startTime}`, { zone }).plus({ hours: 1 });
  const base = { ...freshEntry(id, null, date, kind), zone, startDay: date, endDay: dayKey(end), startTime, endTime: end.toFormat('HH:mm'),
    offsets: [], alarmOffset: kind === 'alarm' ? 0 : defaultAlarmAdvance, alarmNoticeOffset: defaultAlarmNotice };
  const entry = kind === 'alarm' ? patchAlarm({ ...base, title: 'Despertador', endDay: date, endTime: startTime }, changes, now, true)
    : patchEvent({ ...base, mode: 'silent', status: 'pending', includeInTimeline: false }, changes, now);
  return { kind, operation, selector: {}, changes, entry };
}

export function matchesTarget(entry: Entry, calendar: string | null, selector: Selector) {
  return (!selector.targetTitle || searchKey(entry.title).includes(searchKey(selector.targetTitle))) &&
    (!selector.targetCalendar || searchKey(calendar ?? '') === searchKey(selector.targetCalendar));
}

/** What an asked day and time find, both as the phone shows them. */
export function targetOccurrences(entry: Entry, selector: Selector): { day: string; time: string; occurrenceDay?: string; occurrenceKey?: string; detail: Entry }[] {
  const shown = onClock(entry);
  if (!selector.targetDay) return selector.targetTime && selector.targetTime !== shown.startTime ? [] :
    [{ day: shown.startDay, time: shown.startTime, detail: entry }];
  const zone = entry.kind === 'alarm' ? entry.zone : undefined;
  const from = DateTime.fromISO(selector.targetDay, { zone });
  const to = DateTime.fromISO(selector.throughDay ?? selector.targetDay, { zone }).plus({ days: 1 });
  return occurrences(entry.kind === 'alarm' && !entry.enabled ? { ...entry, enabled: true } : entry, from, to).flatMap(item => {
    const detail = occurrenceDraft(entry, item);
    const { startDay, startTime } = onClock(detail);
    if (selector.targetTime && startTime !== selector.targetTime) return [];
    return [{ day: startDay, time: startTime, occurrenceDay: item.day,
      occurrenceKey: entry.icalSchedule && !entry.allDay ? String(+item.start) : item.day, detail }];
  });
}

/** The occurrence a proposal opens; for a whole series, the one its part begins on, where it is a part of a divided one. */
export const proposedOccurrence = (series: Entry, { occurrenceDay, occurrenceKey }: Approval) =>
  occurrenceDay ? recurringOccurrence(series, occurrenceDay, occurrenceKey) : partStart(series);

/** The status of one day, out of the ones its series keeps by day: alone, the day has its own. */
function ownStatus({ status, occurrenceStatuses }: Entry, occurrence: Occurrence): Pick<Entry, 'status' | 'occurrenceStatuses'> {
  const { [occurrenceStatusKey(occurrence) ?? '']: marked, ...others } = occurrenceStatuses ?? {};
  return marked ? { status: marked, occurrenceStatuses: others } : { status, occurrenceStatuses };
}

export function previewEdit(action: ActionSpec, target: Entry, parent: Entry | undefined, approval: Approval, now: DateTime, calendar?: Calendar) {
  const changes = action.changes ?? {};
  if (action.kind === 'alarm') return patchAlarm(target, changes, now);
  const occurrence = parent ? undefined : proposedOccurrence(target, approval);
  const drawn = occurrenceDraft(target, occurrence, parent);
  const opened = occurrence && approval.scope === 'this' ? { ...drawn, ...ownStatus(target, occurrence) } : drawn;
  const next = patchOpened(target, opened, changes, now, calendar, approval.scope === 'this');
  return target.googleSource && sendsToGoogle(calendar) && (!opened.allDay || changes.notificationOffsets != null) ? withGoogleDayNotices(next, calendar) : next;
}

/**
 * The changes asked for, over an event as its editor opens it. A series that moves takes its end along, unless another one is
 * asked for: it does not limit where the series goes. On other days of the week, or for one occurrence `alone`, it stays.
 */
export function patchOpened(stored: Entry, opened: Entry, changes: Fields, now: DateTime, calendar?: Calendar, alone = false): Entry {
  if (opened === stored) return patchEvent(stored, changes, now, calendar);
  const next = patchEvent(alone ? withoutLimits(opened) : { ...opened, until: '' }, changes, now, calendar);
  if (next.frequency === 'none') return next;
  const days = dayDiff(civil(next.startDay), civil(opened.startDay));
  const moved = !alone && sameDays(opened, next, days) ? days : 0;
  return { ...next, ...(alone && { monthlyWeek: opened.monthlyWeek }),
    until: next.until || changes.until != null || !opened.until ? next.until : dayKey(civil(opened.until).plus({ days: moved })) };
}

export function preferredCalendar(calendars: Calendar[], hint?: string | null) {
  if (hint) {
    const name = searchKey(hint);
    return calendars.find(calendar => searchKey(calendar.name) === name || searchKey(calendar.googlePrimaryAccount ?? '') === name);
  }
  const chosen = calendars.find(calendar => calendar.preferred);
  if (chosen) return chosen;
  const visible = calendars.filter(calendar => calendar.visible);
  return visible.find(calendar => calendar.googlePrimaryAccount && !isWorkspaceAccount(calendar.googlePrimaryAccount))
    ?? visible.find(calendar => searchKey(calendar.name) === 'pessoal')
    ?? visible.find(calendar => !calendar.googleSource)
    ?? (visible.length === 1 ? visible[0] : undefined);
}
