import { DateTime } from 'luxon';
import { z } from 'zod';
import { onItsRing, saveAlarmEdits } from '../alarms/alarmEdits';
import { calendarDefaults } from '../settings/creationDefaults';
import { googleCreateBody, preferredOutOfOfficeCalendar } from '../googleCalendar/create';
import { editReachesGoogle } from '../googleCalendar/update';
import { entryEditBlock, withoutOrganizer } from '../googleCalendar/rights';
import {
  attendanceFor, canCreateIn, changeEntryAlert, defaultAlarmTitle, isDay, preferredCreationCalendar, repeats, validateAlarmPause, type Calendar, type CreationDefaults,
  type Entry,
} from '../model';
import { occurrenceDraft, partStart } from '../model/recurringEvents';
import { errorMessage, searchKey } from '../shared/text';
import {
  ActionValidation, alarmFields, eventAlarmsField, eventFields, invalidInputMessage, makeAction, patchAlarm, patchEvent, patchOpened, validateActionEntry,
  withEventAlarms, type EventAlarmInput, type Fields,
} from './actions';
import { dayText, describeChanges } from './entryText';
import { day, optional } from './fields';
import type { RecordChange } from '../storage';
import { googleEditableFields, sendsToGoogle, withGoogleDayNotices } from './googleRules';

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
  /** The record as it was read (edit and delete): the approval is only for it as it is here. */
  before?: Entry; targetId?: string;
  calendarName?: string; google?: boolean; series?: boolean;
  /** Human-readable differences for an edit. */
  changes?: string[];
  /** Standalone alarms this edit takes into the commitment: deleting them waits for it. */
  takes?: string[];
  /** A refused commitment that would wake the user, as the new alarm of a proposal does. */
  wakes?: boolean;
  /** Why the item cannot be approved. */
  problem?: string;
  /** `toGoogle`: it went there and does not come back; `kept`: "Desfazer" left it, changed after the approval. */
  outcome?: { state: 'applied' | 'skipped' | 'failed' | 'undone'; message?: string; toGoogle?: boolean; kept?: boolean };
  /** What the approval changed, while it can be undone. */
  undo?: RecordChange[];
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

function findCalendar(calendars: Calendar[], hint: string | null | undefined) {
  if (!hint) return preferredCreationCalendar(calendars);
  const name = searchKey(hint);
  const calendar = calendars.find(item => searchKey(item.name) === name || searchKey(item.googlePrimaryAccount ?? '') === name);
  if (!calendar) throw new Error(`Não encontrei a agenda “${hint}”.`);
  if (!canCreateIn(calendar)) throw new Error(`A agenda “${calendar.name}” não recebe compromissos novos.`);
  return calendar;
}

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

function target(record: BatchRecord | undefined, kind: 'event' | 'alarm' | undefined, itemId: string) {
  if (!record) throw new Error(`Não encontrei o registro ${itemId}. Busque de novo.`);
  if (kind && (record.entry.kind === 'alarm') !== (kind === 'alarm')) {
    throw new Error(kind === 'alarm' ? 'Este registro é um compromisso, não um despertador.' : 'Este registro é um despertador, não um compromisso.');
  }
  return record;
}

/** The standalone alarms an edit takes into the commitment. */
const takenAlarms = (fields: Record<string, unknown>) => (fields.alarms as EventAlarmInput[] | null | undefined)?.flatMap(alarm => alarm.copyFrom ?? []);

/** A commitment as a proposal shows it: a part of a divided series is seen from where it begins, as the approval takes it. One of Google keeps the dates Google knows. */
export const asProposed = (entry: Entry) => entry.googleSource || entry.googlePending ? entry : occurrenceDraft(entry, partStart(entry));

function updateEvent(fields: Record<string, unknown>, context: BatchContext): BatchItem {
  const record = target(context.records.get(String(fields.id)), 'event', String(fields.id));
  const google = !!record.entry.googleSource || !!record.entry.googlePending;
  const before = asProposed(record.entry);
  const calendar = context.calendars.find(item => item.id === before.calendarId);
  const { id: _id, calendar: hint, alarms, ...rest } = fields;
  const writable = !!before.googlePending || !!before.googleSource && sendsToGoogle(calendar);
  // Marking the series marks every day of it, also those to come.
  if (has(rest.status) && repeats(before)) throw new Error('Numa série, o status é de cada dia. Diga qual dia.');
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
        : before.icalSeries && !has(hint) ? 'Numa série do Google, o Assistente muda a data e o horário de um dia de cada vez. Para a série toda, use a Agenda.'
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
  return { operation: 'edit', kind: 'event', before, entry: after, targetId: before.id,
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
  return { operation: 'edit', kind: 'alarm', before, entry: after, targetId: before.id,
    series: before.frequency !== 'none', changes };
}

function deleteRecord(itemId: string, context: BatchContext): BatchItem {
  const record = target(context.records.get(itemId), undefined, itemId);
  const before = record.entry;
  const kind = before.kind === 'alarm' ? 'alarm' : 'event';
  if (before.googleSource || before.googlePending) {
    throw new Error(repeats(before) ? 'Numa série do Google, o Assistente exclui um dia de cada vez. Diga o dia, ou exclua a série pela Agenda.'
      : 'Exclua este evento na Agenda do Life ou no Google Agenda.');
  }
  return { operation: 'delete', kind, before, targetId: before.id,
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
        calendarName: (item.calendar as string | null) ?? undefined, changes: summaryOf(item), ...(item.wake ? { wakes: true } : {}) });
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

/** Deletions go last: an alarm that moves into a commitment only leaves once the commitment has it. */
export const applyOrder = (items: BatchItem[]) =>
  [...items.keys()].sort((a, b) => Number(items[a]!.operation === 'delete') - Number(items[b]!.operation === 'delete'));
const keptAlarmMessage = 'Mantido: o compromisso que ficaria com este despertador não mudou.';
const keptForNewAlarm = 'Mantido: o despertador novo desta proposta não foi criado.';
const keptForNewEvent = 'Mantido: o compromisso com despertador desta proposta não foi criado.';
/** An alarm is left behind when an edit that would take it is not done, unless another one brings it to the same commitment. */
function leftBehind(alarmId: string, items: BatchItem[], done: (item: BatchItem, index: number) => boolean) {
  const takers = items.flatMap((item, index) => item.takes?.includes(alarmId) ? [{ targetId: item.targetId, done: done(item, index) }] : []);
  return takers.some(taker => !taker.done && !takers.some(other => other.done && other.targetId === taker.targetId));
}
/** Whether the item brings something new that rings: an alarm, or a commitment that wakes the user. */
const createsAlarm = ({ operation, kind, entry, wakes }: BatchItem) => operation === 'create' && (kind === 'alarm' || !!wakes || entry?.mode === 'alarm');
const createdName = ({ entry, changes }: BatchItem) => searchKey(entry?.title ?? changes?.[0] ?? '');
/**
 * Why a deletion has to wait, if it does: the alarm would go without what takes its place. Nothing says which new alarm replaces
 * which, so one that is not made holds them all. `missing`: whether a new alarm could not be made, and not that the user left it out.
 */
export function keptBecause(item: BatchItem, items: BatchItem[], done: (item: BatchItem, index: number) => boolean, missing: (item: BatchItem, index: number) => boolean) {
  if (item.operation !== 'delete') return;
  if (leftBehind(item.targetId!, items, done)) return keptAlarmMessage;
  const absent = item.kind === 'alarm' && items.find((other, index) => createsAlarm(other) && missing(other, index));
  if (absent) return absent.kind === 'alarm' ? keptForNewAlarm : keptForNewEvent;
}
/** An alarm stays where it is when what would take its place cannot be done. */
export const keepStranded = (items: BatchItem[]): BatchItem[] => items.map(item =>
  item.problem ? item : { ...item, problem: keptBecause(item, items, other => !other.problem, other => !!other.problem) });

/** How a commitment wakes the user, when it does. */
const waking = (entry?: Entry) => entry?.mode === 'alarm' ? JSON.stringify([entry.alarmOffset, entry.alarms]) : undefined;
/**
 * Of the edits blocked in earlier rounds, the ones whose standalone alarms still have nowhere to go after this round: without
 * them, deleting those alarms would leave the commitment with none. An alarm stops waiting when an edit takes it, or when the
 * commitment gets alarms of its own instead. Each new alarm that was refused waits until the model tries it again: by its name, or
 * as one more of those the round brings, since the name can be what it corrected.
 */
export function stillWaiting(blocked: BatchItem[], round: BatchItem[]) {
  const taken = new Set(round.flatMap(item => item.takes ?? []));
  const wakes = new Set(round.flatMap(({ entry, before, takes, targetId }) =>
    !takes?.length && waking(entry) && waking(entry) !== waking(before) ? [targetId] : []));
  const untried = new Set((['alarm', 'event'] as const).flatMap(kind => {
    const tries = round.filter(item => item.kind === kind && createsAlarm(item)).map(createdName);
    const others = blocked.filter(item => item.kind === kind && createsAlarm(item)).filter(old => {
      const at = tries.indexOf(createdName(old));
      if (at >= 0) tries.splice(at, 1);
      return at < 0;
    });
    return others.slice(tries.length);
  }));
  return blocked.flatMap(old => {
    if (createsAlarm(old)) return untried.has(old) ? [old] : [];
    const takes = old.targetId && wakes.has(old.targetId) ? [] : old.takes?.filter(id => !taken.has(id)) ?? [];
    return takes.length ? [{ ...old, takes }] : [];
  });
}

/** Every text a call gives for a field, also in one with fields out of place or that is not even valid JSON. */
const namedIn = (field: 'copyFrom' | 'title', value: unknown) =>
  [...(typeof value === 'string' ? value : JSON.stringify(value) ?? '').matchAll(new RegExp(`${field}\\\\*"\\s*:\\s*\\\\*"([^"\\\\]+)`, 'g'))].map(([, text]) => text.trim());
/** A call refused as a whole still says which standalone alarms it would take: deleting them waits for the corrected call. */
export function refusedTakes(input: unknown, problem: string): BatchItem[] {
  const items = (input as { items?: unknown } | null)?.items;
  return (Array.isArray(items) ? items : [input]).flatMap((item: { id?: unknown } | null) => {
    const takes = namedIn('copyFrom', item);
    return takes.length ? [{ operation: 'edit', kind: 'event', targetId: typeof item?.id === 'string' ? item.id.trim() : undefined, takes, problem }] : [];
  });
}

/** A call of new alarms, or of commitments that wake the user, refused as a whole: each one is still an item of the proposal, with the name that can be read. */
export function refusedCreations(kind: BatchItem['kind'], input: unknown, problem: string): BatchItem[] {
  const items = (input as { items?: unknown } | null)?.items;
  const listed = Array.isArray(items) ? items as ({ title?: unknown; wake?: unknown } | null)[] : undefined;
  const refused = (title: unknown): BatchItem => ({ operation: 'create', kind, problem,
    changes: [typeof title === 'string' && title.trim() || (kind === 'alarm' ? defaultAlarmTitle : 'Compromisso')], ...(kind === 'event' ? { wakes: true } : {}) });
  // One that takes a standalone alarm along already waits for it.
  if (kind === 'event') return (listed ?? []).filter(item => item?.wake === true && !namedIn('copyFrom', item).length).map(item => refused(item?.title));
  if (listed?.length) return listed.map(item => refused(item?.title));
  const titles = namedIn('title', input);
  return titles.length ? titles.map(refused) : [refused(undefined)];
}

/** What the model asked for, for an item that could not be prepared. */
function summaryOf(item: Record<string, unknown>) {
  return [item.title, typeof item.startDay === 'string' && isDay(item.startDay) ? dayText(item.startDay) : item.startDay, item.startTime].filter(has).map(String);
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
