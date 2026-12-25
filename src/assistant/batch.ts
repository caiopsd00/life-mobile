import { DateTime } from 'luxon';
import { z } from 'zod';
import { onItsRing, saveAlarmEdits } from '../alarms/alarmEdits';
import { calendarDefaults } from '../settings/creationDefaults';
import { googleCreateBody, preferredOutOfOfficeCalendar } from '../googleCalendar/create';
import { editReachesGoogle, googleAllDayOffsets } from '../googleCalendar/update';
import { entryEditBlock, withoutOrganizer } from '../googleCalendar/rights';
import {
  attendanceFor, canCreateIn, changeEntryAlert, entryAlerts, onClock, preferredCreationCalendar, repeats, skippedDays, validateAlarmPause, type Calendar, type CreationDefaults,
  type Entry, type EventAlarm,
} from '../model';
import { occurrenceDraft, partStart } from '../model/recurringEvents';
import { errorMessage, searchKey } from '../shared/text';
import {
  ActionValidation, alarmFields, eventAlarmsField, eventFields, invalidInputMessage, makeAction, patchAlarm, patchEvent, patchOpened, validateActionEntry,
  withEventAlarms, type EventAlarmInput, type Fields,
} from './actions';
import { day, optional, weekdayNames } from './fields';

/**
 * Proposals for many records at once (for example every alarm in a screenshot). Each item is validated here and
 * shown to the user with what changes; nothing is written, and nothing reaches Google, until the user approves
 * the items in the chat. Items that cannot be done carry the reason and cannot be approved.
 */


const alarmExtraFields = {
  group: optional(z.string().trim().max(40).describe('Grupo do despertador. String vazia remove do grupo.')),
  rampSeconds: optional(z.number().int().min(0).max(300).describe('Aumento gradual do volume em segundos; 0 toca no volume cheio.')),
  pauseFrom: optional(z.union([z.literal(''), day]).describe('Pausa o despertador a partir deste dia. String vazia em pauseFrom e pauseUntil remove a pausa.')),
  pauseUntil: optional(z.union([z.literal(''), day]).describe('Último dia da pausa, incluído.')),
};
const eventItem = { ...eventFields, outOfOffice: optional(z.boolean().describe('Cria um Fora do escritório na agenda marcada para isso.')) };
const alarmItem = { ...alarmFields, ...alarmExtraFields };
const id = z.string().trim().min(1).describe('id devolvido por search.');

export const batchSchemas = {
  create_events: z.strictObject({ items: z.array(z.strictObject(eventItem)).min(1) }),
  create_alarms: z.strictObject({ items: z.array(z.strictObject(alarmItem)).min(1) }),
  update_events: z.strictObject({ items: z.array(z.strictObject({ id, ...eventFields, alarms: eventAlarmsField })).min(1) }),
  update_alarms: z.strictObject({ items: z.array(z.strictObject({ id, ...alarmItem })).min(1) }),
  delete_records: z.strictObject({ ids: z.array(id).min(1) }),
};
export type BatchTool = keyof typeof batchSchemas;

export type BatchItem = {
  operation: 'create' | 'edit' | 'delete'; kind: 'event' | 'alarm';
  /** The record as it will be saved (create and edit). */
  entry?: Entry;
  /** The record as it is now (edit and delete), with the revision the approval is checked against. */
  before?: Entry; targetId?: string; targetRevision?: number;
  calendarName?: string; google?: boolean; series?: boolean;
  /** Human-readable differences for an edit. */
  changes?: string[];
  /** Standalone alarms this edit takes into the commitment: deleting them waits for it. */
  takes?: string[];
  /** Why the item cannot be approved. */
  problem?: string;
  outcome?: { state: 'applied' | 'skipped' | 'failed'; message?: string };
};
export type BatchProposal = { state: 'pending' | 'confirmed' | 'denied'; items: BatchItem[]; result?: string };
export type BatchRecord = { entry: Entry; revision: number };
export type BatchContext = {
  now: DateTime; calendars: Calendar[]; defaults: CreationDefaults; newId: () => string;
  records: Map<string, BatchRecord>;
  /** The rings that wait in Android, as in a snooze: changing their alarm does not end them. */
  held?: Parameters<typeof onItsRing>[2];
};

const has = (value: unknown) => value !== null && value !== undefined;
const onlyFields = <T extends Record<string, unknown>>(item: T, keys: readonly string[]) =>
  Object.fromEntries(keys.map(key => [key, item[key]]).filter(([, value]) => has(value))) as Fields;

/** What the Life changes in a Google event: alerts and color also change in Google; the rest only changes in Google Calendar. */
const googleLocalFields = ['notificationOffsets', 'wake', 'alarmOffset', 'alarms', 'status', 'color', 'attendance', 'includeInTimeline'];
const googleTextFields = ['title', 'location', 'description'];
const googleTimingFields = ['startDay', 'endDay', 'startTime', 'endTime', 'durationMinutes', 'allDay'];
const googleRepeatFields = ['frequency', 'interval', 'weekdays', 'until'];

/**
 * What the assistant may change in a Google event. In an agenda the Life can write to, also Google's own fields,
 * as in the editor; a series takes only text changes here, since its dates follow Google's own rule.
 */
function googleEditableFields(entry: Entry, writable: boolean, blocked: boolean) {
  if (!writable || blocked) return googleLocalFields;
  if (entry.icalSeries) return [...googleLocalFields, ...googleTextFields];
  if (entry.icalParentId) return [...googleLocalFields, ...googleTextFields, ...googleTimingFields];
  return [...googleLocalFields, ...googleTextFields, ...googleTimingFields, ...googleRepeatFields];
}

function findCalendar(calendars: Calendar[], hint: string | null | undefined) {
  if (!hint) return preferredCreationCalendar(calendars);
  const name = searchKey(hint);
  const calendar = calendars.find(item => searchKey(item.name) === name || searchKey(item.googlePrimaryAccount ?? '') === name);
  if (!calendar) throw new Error(`Não encontrei a agenda “${hint}”.`);
  if (!canCreateIn(calendar)) throw new Error(`A agenda “${calendar.name}” não recebe compromissos novos.`);
  return calendar;
}

const sendsToGoogle = (calendar?: Calendar) => !!calendar?.googleSource && !!calendar.googleWritable;

/** Google counts the notices of a whole day back from midnight: a later one goes to the day before, as the editor does. */
const withGoogleDayNotices = (entry: Entry, calendar?: Calendar): Entry =>
  entry.allDay && entryAlerts(entry, calendar).notification ? { ...entry, offsets: googleAllDayOffsets(entry) } : entry;

function alarmExtras(entry: Entry, fields: Record<string, unknown>) {
  let next = { ...entry };
  if (has(fields.group)) next.alarmGroup = String(fields.group).trim() || undefined;
  if (has(fields.rampSeconds)) next.rampSeconds = fields.rampSeconds as number;
  if (has(fields.pauseFrom) || has(fields.pauseUntil)) {
    const from = (fields.pauseFrom ?? next.alarmPause?.startDay ?? '') as string;
    const until = (fields.pauseUntil ?? next.alarmPause?.endDay ?? '') as string;
    const pause = from || until ? { ...(from ? { startDay: from } : {}), ...(until ? { endDay: until } : {}) } : null;
    const issue = validateAlarmPause(pause);
    if (issue) throw new Error(issue);
    next = { ...next, alarmPause: pause };
  }
  return next;
}

function createEvent(fields: Record<string, unknown>, context: BatchContext): BatchItem {
  const { calendars, now } = context;
  const away = fields.outOfOffice === true;
  const calendar = away ? preferredOutOfOfficeCalendar(calendars) : findCalendar(calendars, fields.calendar as string | null);
  if (!calendar) throw new Error(away ? 'Marque uma agenda como “Afetada pelo Fora do escritório” em Agendas.'
    : 'Nenhuma agenda recebe compromissos novos. Crie uma agenda local ou autorize o envio ao Google.');
  const defaults = calendarDefaults(context.defaults, calendar);
  const timed = !fields.allDay && !has(fields.endTime) && !has(fields.endDay) && !has(fields.durationMinutes);
  const { notificationOffsets, wake, alarmOffset, outOfOffice: _away, ...rest } = fields;
  const spec = makeAction('event', 'create', {
    ...rest, ...(away && !has(rest.title) ? { title: 'Fora do escritório' } : {}),
    durationMinutes: timed ? defaults.event.duration : rest.durationMinutes,
  }, context.newId(), now);
  let entry: Entry = { ...spec.entry!, ...defaults.alarm, calendarId: calendar.id, offsets: [], alarmOffset: defaults.event.alarmOffset, mode: 'silent' };
  if (defaults.event.timeline && !away && !has(rest.includeInTimeline) && attendanceFor(entry) === 'inPerson') entry = { ...entry, includeInTimeline: true };
  if (away) {
    entry = { ...entry, kind: 'away', awayDeclineNew: true, busy: true };
  } else {
    const offsets = (notificationOffsets as number[] | null | undefined) ?? (defaults.event.notify ? defaults.event.offsets : []);
    if (offsets.length) entry = { ...changeEntryAlert({ ...entry, offsets: [...new Set(offsets)].sort((a, b) => a - b) }, calendar, 'notification', true) };
    const ring = (wake as boolean | null | undefined) ?? defaults.event.wake;
    if (ring) entry = { ...changeEntryAlert(entry, calendar, 'alarm', true), alarmOffset: (alarmOffset as number | null | undefined) ?? defaults.event.alarmOffset };
    if (!ring && has(alarmOffset)) throw new Error('Ligue o despertador do compromisso para definir a antecedência.');
  }
  const google = sendsToGoogle(calendar);
  if (google && !away) entry = withGoogleDayNotices(entry, calendar);
  validateActionEntry(entry);
  // Catch what Google would refuse now, instead of after approval in the outbox.
  if (google) googleCreateBody(entry);
  return { operation: 'create', kind: 'event', entry, calendarName: calendar.name, google, series: repeats(entry) };
}

function createAlarm(fields: Record<string, unknown>, context: BatchContext): BatchItem {
  const { defaults, now } = context;
  const { group, rampSeconds, pauseFrom, pauseUntil, ...rest } = fields;
  const spec = makeAction('alarm', 'create', rest, context.newId(), now);
  const base = spec.entry!;
  let entry: Entry = {
    ...base,
    sound: has(rest.sound) ? base.sound : defaults.alarm.sound,
    alarmTone: has(rest.sound) ? undefined : defaults.alarm.alarmTone,
    vibrate: has(rest.vibrate) ? base.vibrate : defaults.alarm.vibrate,
    snooze: has(rest.snooze) ? base.snooze : defaults.alarm.snooze,
    ringMinutes: has(rest.ringMinutes) ? base.ringMinutes : defaults.alarm.ringMinutes,
    rampSeconds: defaults.alarm.rampSeconds ?? 0,
    alarmNoticeOffset: has(rest.alarmNoticeOffset) ? base.alarmNoticeOffset : defaults.alarm.alarmNoticeOffset,
  };
  entry = validateActionEntry(alarmExtras(entry, { group, rampSeconds, pauseFrom, pauseUntil }));
  return { operation: 'create', kind: 'alarm', entry, series: entry.frequency !== 'none' };
}

const fieldLabels: Record<string, string> = {
  title: 'Título', startDay: 'Início', endDay: 'Término', startTime: 'Hora inicial', endTime: 'Hora final', allDay: 'Dia inteiro',
  calendarId: 'Agenda', location: 'Local', description: 'Descrição', guests: 'E-mails', meeting: 'Link', frequency: 'Repetição',
  interval: 'Intervalo', weekdays: 'Dias', until: 'Repetir até', attendance: 'Modalidade', includeInTimeline: 'Cronograma',
  status: 'Status', busy: 'Ocupado', visibility: 'Visibilidade', color: 'Cor', offsets: 'Notificar antes (min)', mode: 'Alerta',
  alarmOffset: 'Despertar antes (min)', enabled: 'Ligado', sound: 'Som', vibrate: 'Vibrar', snooze: 'Soneca (min)',
  ringMinutes: 'Toque (min)', rampSeconds: 'Aumento gradual (s)', alarmNoticeOffset: 'Aviso antes (min)', skipDay: 'Pular o dia',
  alarmGroup: 'Grupo', alarmPause: 'Pausa', alarms: 'Despertadores',
};
const alarmText = (alarm: EventAlarm) => [`${alarm.alarmOffset ?? 0} min antes`, alarm.text ? `"${alarm.text}"` : '',
  alarm.alarmEnabled === false ? 'desligado' : ''].filter(Boolean).join(' ');
const shown = (key: string, value: unknown, calendars: Calendar[]) => {
  if (value === undefined || value === null || value === '') return '—';
  if (key === 'calendarId') return calendars.find(calendar => calendar.id === value)?.name ?? '—';
  if (key === 'skipDay') return skippedDays(String(value)).join(', ');
  if (key === 'weekdays') return (value as number[]).length ? (value as number[]).map(item => weekdayNames[item]).join(', ') : '—';
  if (key === 'mode') return { silent: 'Nenhum', notification: 'Notificação', alarm: 'Despertador', inherit: 'Da agenda' }[value as string] ?? String(value);
  if (key === 'alarmPause') {
    const pause = value as { startDay?: string; endDay?: string };
    return [pause.startDay, pause.endDay].filter(Boolean).join(' a ') || 'Desligado';
  }
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (key === 'alarms') return (value as EventAlarm[]).length ? (value as EventAlarm[]).map(alarmText).join('; ') : '—';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
  return String(value);
};

/** What an approval would change, field by field, in the words of the app. */
function describeChanges(stored: Entry, changed: Entry, { calendars, now }: BatchContext) {
  const [before, after] = [onClock(stored, now), onClock(changed, now)];
  return Object.keys(fieldLabels).flatMap(key => {
    const old = (before as Record<string, unknown>)[key];
    const next = (after as Record<string, unknown>)[key];
    if (JSON.stringify(old ?? null) === JSON.stringify(next ?? null)) return [];
    if (key === 'endDay' && before.endDay === before.startDay && after.endDay === after.startDay) return [];
    // A repeating alarm's start day and offset are bookkeeping for its next ring, not something the user set.
    if (after.kind === 'alarm' && (key === 'alarmOffset' || key === 'endDay' || key === 'startDay' && before.frequency !== 'none' && after.frequency !== 'none')) return [];
    return [`${fieldLabels[key]}: ${shown(key, old, calendars)} → ${shown(key, next, calendars)}`];
  });
}

function target(record: BatchRecord | undefined, kind: 'event' | 'alarm' | undefined, itemId: string) {
  if (!record) throw new Error(`Não encontrei o registro ${itemId}. Busque de novo.`);
  if (kind && (record.entry.kind === 'alarm') !== (kind === 'alarm')) {
    throw new Error(kind === 'alarm' ? 'Este registro é um compromisso, não um despertador.' : 'Este registro é um despertador, não um compromisso.');
  }
  return record;
}

/** The standalone alarms an edit takes into the commitment. */
const takenAlarms = (fields: Record<string, unknown>) => (fields.alarms as EventAlarmInput[] | null | undefined)?.flatMap(alarm => alarm.copyFrom ?? []);

function updateEvent(fields: Record<string, unknown>, context: BatchContext): BatchItem {
  const record = target(context.records.get(String(fields.id)), 'event', String(fields.id));
  const google = !!record.entry.googleSource || !!record.entry.googlePending;
  // A part of a divided series is seen from where it begins, as the approval takes it. One of Google keeps the dates Google knows.
  const before = google ? record.entry : occurrenceDraft(record.entry, partStart(record.entry));
  const calendar = context.calendars.find(item => item.id === before.calendarId);
  const { id: _id, calendar: hint, alarms, ...rest } = fields;
  const writable = !!before.googlePending || !!before.googleSource && sendsToGoogle(calendar);
  // Marking the series marks every day of it, also those to come.
  if (has(rest.status) && repeats(before)) throw new Error('Numa série, o status é de cada dia. Marque o dia na Agenda do Life.');
  if (!google && before.icalSeries && (has(rest.until) || has(rest.interval)) && !has(rest.frequency) && !has(rest.weekdays)) {
    throw new Error('Esta série veio de um arquivo e só muda o fim ou o intervalo com uma repetição nova. Informe também a repetição.');
  }
  if (google) {
    const editBlock = writable && !before.googlePending ? entryEditBlock(before, calendar) : undefined;
    const allowed = googleEditableFields(before, writable, !!editBlock);
    const blocked = Object.keys(rest).filter(key => has(rest[key]) && !allowed.includes(key));
    if (blocked.length || has(hint)) {
      throw new Error(editBlock && blocked.length ? editBlock : !writable
        ? 'Esta agenda do Google não recebe alterações do Life: aqui só mudam alertas, status, cor e modalidade, que ficam no Life.'
        : before.icalSeries && !has(hint) ? 'Em séries do Google, mude data, horário e repetição pelo editor do Life.'
          : 'Eventos do Google não mudam de agenda pelo Life, nem participantes ou videoconferência.');
    }
  }
  const asked = onlyFields(rest, Object.keys(eventFields));
  // A series that came from a file keeps its own repetition, end and all, unless a new one is asked for.
  let after = before.icalSeries ? patchEvent(before, asked, context.now, calendar) : patchOpened(record.entry, before, asked, context.now, calendar);
  if (writable && (!before.allDay || has(rest.notificationOffsets))) after = withGoogleDayNotices(after, calendar);
  if (has(alarms)) {
    if (has(rest.wake) || has(rest.alarmOffset)) throw new Error('Use alarms ou wake e alarmOffset, apenas uma opção.');
    after = validateActionEntry(withEventAlarms(after, alarms as EventAlarmInput[], { calendar, defaults: calendarDefaults(context.defaults, calendar).alarm, newId: context.newId,
      source: id => context.records.get(id)?.entry }));
  }
  if (has(hint)) {
    const destination = findCalendar(context.calendars, hint as string);
    if (sendsToGoogle(destination) && destination.id !== before.calendarId) throw new Error('Para levar um compromisso ao Google, crie um novo nessa agenda.');
    after = { ...after, calendarId: destination.id };
  }
  const changes = describeChanges(before, after, context);
  // Nothing to wait for here: an alarm this commitment would take is already in it.
  if (!changes.length) return { operation: 'edit', kind: 'event', before, targetId: before.id, problem: 'Nada mudaria neste compromisso.' };
  return { operation: 'edit', kind: 'event', before, entry: after, targetId: before.id, targetRevision: record.revision,
    calendarName: context.calendars.find(item => item.id === after.calendarId)?.name, series: repeats(before), changes,
    takes: takenAlarms(fields),
    ...(editReachesGoogle(before, after, sendsToGoogle(calendar)) ? { google: true } : {}) };
}

function updateAlarm(fields: Record<string, unknown>, context: BatchContext): BatchItem {
  const record = target(context.records.get(String(fields.id)), 'alarm', String(fields.id));
  const before = record.entry;
  const { id: _id, group, rampSeconds, pauseFrom, pauseUntil, ...rest } = fields;
  const patched = patchAlarm(before, onlyFields(rest, Object.keys(alarmFields)), context.now);
  let after = alarmExtras(patched, { group, rampSeconds, pauseFrom, pauseUntil });
  if (rest.enabled !== false) {
    const saved = saveAlarmEdits(before, { ...after, skipDay: before.skipDay }, context.now);
    const kept = has(rest.startDay) ? saved : onItsRing(before, saved, context.held ?? []);
    after = has(rest.skipDay) ? { ...kept, skipDay: patched.skipDay } : kept;
  }
  after = validateActionEntry(after);
  const changes = describeChanges(before, after, context);
  if (!changes.length) throw new Error('Nada mudaria neste despertador.');
  return { operation: 'edit', kind: 'alarm', before, entry: after, targetId: before.id, targetRevision: record.revision,
    series: before.frequency !== 'none', changes };
}

function deleteRecord(itemId: string, context: BatchContext): BatchItem {
  const record = target(context.records.get(itemId), undefined, itemId);
  const before = record.entry;
  const kind = before.kind === 'alarm' ? 'alarm' : 'event';
  if (before.googleSource || before.googlePending) throw new Error('Exclua este evento na Agenda do Life ou no Google Agenda.');
  return { operation: 'delete', kind, before, targetId: before.id, targetRevision: record.revision,
    calendarName: context.calendars.find(item => item.id === before.calendarId)?.name, series: repeats(before) };
}

/** Ids a batch call refers to, so their current records can be loaded before preparing it. */
export function batchTargets(tool: BatchTool, input: unknown) {
  const parsed = batchSchemas[tool].safeParse(input);
  if (!parsed.success) return [];
  const data = parsed.data as { items?: { id?: string; alarms?: { copyFrom?: string | null }[] | null }[]; ids?: string[] };
  // A standalone alarm lending its settings is read too.
  return data.ids ?? data.items?.flatMap(item => [...(item.id ? [item.id] : []),
    ...(item.alarms ?? []).flatMap(alarm => alarm.copyFrom ? [alarm.copyFrom] : [])]) ?? [];
}

export function prepareBatch(tool: BatchTool, input: unknown, context: BatchContext): BatchItem[] {
  const parsed = batchSchemas[tool].safeParse(input);
  if (!parsed.success) {
    throw new ActionValidation(invalidInputMessage(parsed.error.issues), [], 'INVALID_INPUT');
  }
  const data = parsed.data as { items?: Record<string, unknown>[]; ids?: string[] };
  const seen = new Set<string>();
  const run = (make: () => BatchItem, fallback: BatchItem): BatchItem => {
    try { return make(); } catch (error) { return { ...fallback, problem: errorMessage(error, 'Não foi possível preparar este item.') }; }
  };
  if (data.ids) return data.ids.map(itemId => {
    if (seen.has(itemId)) return { operation: 'delete', kind: 'event', targetId: itemId, problem: 'Item repetido neste pedido.' };
    seen.add(itemId);
    return run(() => deleteRecord(itemId, context), { operation: 'delete', kind: 'event', targetId: itemId,
      before: context.records.get(itemId)?.entry });
  });
  return data.items!.map(item => {
    const itemId = item.id as string | undefined;
    if (itemId) {
      if (seen.has(itemId)) return { operation: 'edit', kind: tool === 'update_alarms' ? 'alarm' : 'event', targetId: itemId, takes: takenAlarms(item), problem: 'Item repetido neste pedido.' };
      seen.add(itemId);
    }
    switch (tool) {
      case 'create_events': return run(() => createEvent(item, context), { operation: 'create', kind: 'event', entry: undefined,
        calendarName: (item.calendar as string | null) ?? undefined, changes: summaryOf(item) });
      case 'create_alarms': return run(() => createAlarm(item, context), { operation: 'create', kind: 'alarm', changes: summaryOf(item) });
      case 'update_events': return run(() => updateEvent(item, context), { operation: 'edit', kind: 'event', targetId: itemId,
        takes: takenAlarms(item), before: context.records.get(itemId ?? '')?.entry });
      default: return run(() => updateAlarm(item, context), { operation: 'edit', kind: 'alarm', targetId: itemId,
        before: context.records.get(itemId ?? '')?.entry });
    }
  });
}

/** What a proposal does, apart from the ids created for it. */
const effect = ({ operation, kind, targetId, entry }: BatchItem) =>
  JSON.stringify([operation, kind, targetId ?? null, entry ?? null], (key, value: unknown) => key === 'id' ? undefined : value);
export const sameProposal = (one: BatchItem, other: BatchItem) => effect(one) === effect(other);

export const keptAlarmMessage = 'Mantido: o compromisso que ficaria com este despertador não mudou.';
/** An alarm is left behind when an edit that would take it is not done, unless another one brings it to the same commitment. */
export function leftBehind(alarmId: string, items: BatchItem[], done: (item: BatchItem, index: number) => boolean) {
  const takers = items.flatMap((item, index) => item.takes?.includes(alarmId) ? [{ targetId: item.targetId, done: done(item, index) }] : []);
  return takers.some(taker => !taker.done && !takers.some(other => other.done && other.targetId === taker.targetId));
}
/** An alarm that would move into a commitment stays where it is when the change to that commitment cannot be done. */
export function keepStranded(items: BatchItem[]): BatchItem[] {
  return items.map(item => item.operation === 'delete' && !item.problem && leftBehind(item.targetId!, items, edit => !edit.problem)
    ? { ...item, problem: keptAlarmMessage } : item);
}

/** How a commitment wakes the user, when it does. */
const waking = (entry?: Entry) => entry?.mode === 'alarm' ? JSON.stringify([entry.alarmOffset, entry.alarms]) : undefined;
/**
 * Of the edits blocked in earlier rounds, the ones whose standalone alarms still have nowhere to go after this round: without
 * them, deleting those alarms would leave the commitment with none. An alarm stops waiting when an edit takes it, or when the
 * commitment gets alarms of its own instead.
 */
export function stillWaiting(blocked: BatchItem[], round: BatchItem[]) {
  const taken = new Set(round.flatMap(item => item.takes ?? []));
  const wakes = new Set(round.flatMap(({ entry, before, takes, targetId }) =>
    !takes?.length && waking(entry) && waking(entry) !== waking(before) ? [targetId] : []));
  return blocked.flatMap(old => {
    const takes = wakes.has(old.targetId) ? [] : old.takes?.filter(id => !taken.has(id)) ?? [];
    return takes.length ? [{ ...old, takes }] : [];
  });
}

/** An update_events call refused as a whole still says which standalone alarms it would take: deleting them waits for the corrected call. */
export function refusedTakes(tool: BatchTool, input: unknown, problem: string): BatchItem[] {
  const list = (value: unknown) => (Array.isArray(value) ? value : []) as (Record<string, unknown> | null)[];
  if (tool !== 'update_events') return [];
  return list((input as { items?: unknown } | null)?.items).flatMap(item => {
    const takes = list(item?.alarms).flatMap(alarm => typeof alarm?.copyFrom === 'string' ? [alarm.copyFrom] : []);
    return takes.length ? [{ operation: 'edit', kind: 'event', targetId: typeof item?.id === 'string' ? item.id.trim() : undefined, takes, problem }] : [];
  });
}

/** What the model asked for, for an item that could not be prepared. */
function summaryOf(item: Record<string, unknown>) {
  return [item.title, item.startDay, item.startTime].filter(has).map(String);
}

export function batchSummary(items: BatchItem[]) {
  const ready = items.filter(item => !item.problem);
  const count = (operation: BatchItem['operation'], kind: BatchItem['kind']) => ready.filter(item => item.operation === operation && item.kind === kind).length;
  const parts = ([['create', 'event', 'compromisso', 'compromissos', 'criar'], ['create', 'alarm', 'despertador', 'despertadores', 'criar'],
    ['edit', 'event', 'compromisso', 'compromissos', 'editar'], ['edit', 'alarm', 'despertador', 'despertadores', 'editar'],
    ['delete', 'event', 'compromisso', 'compromissos', 'excluir'], ['delete', 'alarm', 'despertador', 'despertadores', 'excluir']] as const)
    .flatMap(([operation, kind, one, many, verb]) => {
      const total = count(operation, kind);
      return total ? [`${verb} ${total} ${total === 1 ? one : many}`] : [];
    });
  return { ready: ready.length, blocked: items.length - ready.length, text: parts.join(', ') };
}

/** The result handed back to the model: enough to explain problems, without repeating whole records. */
export function batchToolOutput(items: BatchItem[]) {
  const { ready, blocked } = batchSummary(items);
  return {
    ok: ready > 0, message: ready ? `${ready} item(ns) aguardando aprovação no Life.` : 'Nenhum item pode ser proposto.',
    ...(blocked ? { problems: items.flatMap((item, index) => item.problem ? [{ index, problem: withoutOrganizer(item.problem) }] : []) } : {}),
  };
}
