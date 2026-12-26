import type { Database } from './database';
import { DateTime } from 'luxon';
import {
  type ActionSpec, type Approval, type AssistantAction, matchesTarget, previewEdit, proposedOccurrence, reviewedProposal, type Target, targetOccurrences,
  validateActionEntry,
} from '../assistant/actions';
import { answeredElsewhere, type ChatScope, pendingAssistantAction, stillAnswering } from '../assistant/history';
import { type Calendar, dayKey, eventStatus, occurrenceStatusKey, repeats } from '../model';
import { settleEdit } from '../model/edits';
import { editImportedTiming } from '../model/icalSchedule';
import { occurrenceDraft, type RecurringAction, type RecurringScope } from '../model/recurringEvents';
import { googleOccurrenceBlock, onlyStatus } from '../assistant/googleRules';
import { uiSlice } from '../shared/uiSlice';
import { entrySeries, ordinaryWindow } from './entryQueries';
import { readChatMessage, saveResolvedMessage } from './assistantChat';
import { assistantRow, type AssistantRow, assistantSelect, calendarExists, createApproved } from './assistantRows';
import { database, writeTransaction } from './connection';
import { decodeEntry } from './entries';
import { deleteEntryRow } from './entryRows';
import { writeEntry } from './entryWrites';
import { googleWriteAccess } from './googleAccess';
import { tracked } from './assistantUndo';
import { changeGoogleSeries } from './googleSeries';
import { applyRecurringMutation } from './recurringWrites';

type Applied = NonNullable<AssistantAction['result']>;
const recordLabel = { alarm: 'Despertador', event: 'Compromisso' } as const;
const scopeLabel: Record<RecurringScope, string> = {
  this: 'Só este evento', following: 'Este evento e os seguintes', all: 'Toda a série', until: 'Deste evento até o dia escolhido',
};

/** A search shows at most this many occurrences, read from the database in pages. */
const matchLimit = 48;
const matchPage = 80;

async function matchAssistantEntries(db: Database, action: ActionSpec) {
  const { selector } = action;
  const start = selector.targetDay && DateTime.fromISO(selector.targetDay).minus({ days: 2 });
  const end = selector.targetDay && DateTime.fromISO(selector.throughDay ?? selector.targetDay).plus({ days: 2 });
  const dateCondition = start && end ? `AND e.id IN (
    SELECT id FROM entries WHERE ${ordinaryWindow} UNION ALL SELECT id FROM entries WHERE ${entrySeries}
  )` : '';
  const dates = start && end ? [dayKey(start), dayKey(end)] : [];
  const kind = action.kind === 'alarm' ? "= 'alarm'" : "<> 'alarm'";
  const matched: Target[] = [];
  let cursor = 0;
  const slice = uiSlice();
  while (matched.length <= matchLimit) {
    const rows = await db.getAllAsync<AssistantRow>(`${assistantSelect}
      WHERE e.rowid > ? AND json_extract(e.body, '$.kind') ${kind} ${dateCondition}
      ORDER BY e.rowid LIMIT ${matchPage}`, cursor, ...dates);
    for (const row of rows) {
      const entry = decodeEntry(row);
      if (!matchesTarget(entry, row.calendarName, selector)) continue;
      for (const item of targetOccurrences(entry, selector)) {
        matched.push({ ...item, entry, revision: row.revision, calendar: row.calendarName ?? undefined });
        if (matched.length > matchLimit) break;
      }
      if (matched.length > matchLimit) break;
      if (slice.due()) await slice.pause();
    }
    if (rows.length < matchPage) break;
    cursor = rows[rows.length - 1].rowid;
  }
  matched.sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time) || a.entry.title.localeCompare(b.entry.title));
  return { items: matched.slice(0, matchLimit), hasMore: matched.length > matchLimit };
}

export async function loadAssistantTargets(action: ActionSpec) {
  if (action.operation !== 'edit' && action.operation !== 'delete') throw new Error('Esta ação não precisa selecionar um registro.');
  return matchAssistantEntries(await database(), action);
}

export async function loadAssistantParent(id: string) {
  const row = await assistantRow(await database(), id);
  return row ? { entry: decodeEntry(row), revision: row.revision } : null;
}

async function pendingAction(db: Database, scope: ChatScope, messageId: number) {
  const message = await readChatMessage(db, scope, messageId);
  const action = message?.role === 'assistant' ? pendingAssistantAction(message) : undefined;
  if (!message || message.role !== 'assistant' || !action || action.state !== 'pending') throw new Error('Esta ação já foi resolvida.');
  if (answeredElsewhere(message, scope.tab)) throw new Error(stillAnswering);
  return { message, action };
}

export async function resolveAssistantAction(scope: ChatScope, messageId: number, approval: Approval | null, newId: string) {
  return writeTransaction(async db => {
    const { message, action } = await pendingAction(db, scope, messageId);
    if (!approval) {
      message.action = { ...action, state: 'denied', result: { message: 'Ação negada.' } };
    } else {
      const { undo, ...result } = await tracked(db, approval.targetId, () => applyAssistantAction(db, action, approval, newId, DateTime.local()));
      message.action = { ...action, state: 'confirmed', result, ...(undo ? { undo } : {}) };
    }
    delete message.proposal;
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

async function applyAssistantAction(db: Database, action: ActionSpec, approval: Approval, newId: string, now: DateTime): Promise<Applied> {
  if (action.operation === 'view') {
    const { items, hasMore } = await matchAssistantEntries(db, action);
    return { message: items.length ? `${items.length} resultado(s)${hasMore ? ' · refine os filtros para ver outros' : ''}.` : 'Nenhum registro encontrado para esse pedido.',
      entries: items.map(({ detail }) => detail), hasMore };
  }
  const calendarId = approval.edited ? approval.edited.entry.calendarId : approval.calendarId;
  if (calendarId && (calendarId === 'alarms' || !await calendarExists(db, calendarId))) {
    throw new Error('A agenda escolhida não está disponível.');
  }
  return action.operation === 'create' ? createProposed(db, action, approval, calendarId ?? null, now)
    : changeProposed(db, action, approval, calendarId ?? null, newId, now);
}

async function createProposed(db: Database, { kind, entry: proposed }: ActionSpec, approval: Approval, calendarId: string | null, now: DateTime): Promise<Applied> {
  if (!proposed || proposed.kind !== kind || kind === 'event' && !calendarId) throw new Error('Revise os dados e escolha a agenda.');
  const entry = { ...reviewedProposal(proposed, approval.edited), calendarId: kind === 'event' ? calendarId : null };
  const trigger = DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone });
  if (kind === 'alarm' && +trigger <= +now) throw new Error('O horário desta proposta já passou. Edite a proposta para escolher outro horário.');
  validateActionEntry(entry);
  const toGoogle = await createApproved(db, entry);
  return { message: `${recordLabel[kind]} salvo no Life${toGoogle ? ' e na fila de envio ao Google Agenda' : ''}.`, entries: [entry], toGoogle };
}

/** The record an approval is for and its series, as long as both are still as the proposal showed them. */
async function openProposed(db: Database, action: ActionSpec, approval: Approval) {
  const { kind } = action;
  const selected = approval.targetId ? await assistantRow(db, approval.targetId) : undefined;
  if (!selected || selected.revision !== approval.targetRevision) throw new Error('O registro mudou. Atualize a proposta antes de confirmar.');
  const target = decodeEntry(selected);
  if ((target.kind === 'alarm') !== (kind === 'alarm') || !matchesTarget(target, selected.calendarName, action.selector)
    || !targetOccurrences(target, action.selector).some(occurrence => occurrence.occurrenceDay === approval.occurrenceDay
      && occurrence.occurrenceKey === approval.occurrenceKey)) {
    throw new Error('O registro escolhido não corresponde ao pedido.');
  }
  const parent = target.icalParentId ? await assistantRow(db, target.icalParentId) : undefined;
  if (parent?.revision !== approval.parentRevision) throw new Error('A série mudou. Atualize a proposta antes de confirmar.');
  const series = parent ? decodeEntry(parent) : target;
  const seriesAction = kind === 'event' && (repeats(series) || !!parent);
  if (seriesAction && (!approval.scope || approval.scope !== 'all' && !approval.occurrenceDay && !parent)) {
    throw new Error('Escolha a data da ocorrência e quais eventos da série quer alterar.');
  }
  const stored = target.calendarId ? await db.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', target.calendarId) : undefined;
  const access = target.googleSource ? await googleWriteAccess(db, target.googleSource) : undefined;
  const calendar: Calendar | undefined = stored ? { ...JSON.parse(stored.body) as Calendar, googleWritable: !!access, googleWriteAccount: access?.email } : undefined;
  const occurrence = seriesAction && !parent ? proposedOccurrence(series, approval) : undefined;
  if (seriesAction && approval.scope !== 'all' && !occurrence && !parent) throw new Error('A ocorrência escolhida não está mais disponível.');
  if ([target, series].some(entry => entry.googleSource || entry.googlePending)) {
    const block = googleOccurrenceBlock({ target, series, calendar, scope: approval.scope, changes: action.changes, detail: occurrenceDraft(target, occurrence, parent ? series : undefined) });
    if (block) throw new Error(block);
  }
  return { target, parent, series, seriesAction, occurrence, calendar };
}

/** The day of a Google series an approval deletes: it goes from Google before `confirmGoogleDeletion`. */
export async function googleDeletionToConfirm(scope: ChatScope, messageId: number, approval: Approval): Promise<RecurringAction | undefined> {
  return writeTransaction(async db => {
    const { action } = await pendingAction(db, scope, messageId);
    if (action.operation !== 'delete' || action.kind !== 'event') return;
    const { target, series, occurrence } = await openProposed(db, action, approval);
    return series.googleSource ? { series, original: target, occurrence, scope: 'this', keepImportedRepeat: true } : undefined;
  });
}

export async function confirmGoogleDeletion(scope: ChatScope, messageId: number) {
  return writeTransaction(async db => {
    const { message, action } = await pendingAction(db, scope, messageId);
    message.action = { ...action, state: 'confirmed', result: { message: `Compromisso excluído do Life e do Google Agenda. ${scopeLabel.this}.`, toGoogle: true } };
    delete message.proposal;
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

/** Edits or deletes the record the user approved, as long as it, and its series, are still as the proposal showed them. */
async function changeProposed(db: Database, action: ActionSpec, approval: Approval, calendarId: string | null, newId: string, now: DateTime): Promise<Applied> {
  const { kind, operation } = action;
  const { target, parent, series, seriesAction, occurrence, calendar } = await openProposed(db, action, approval);
  if (series.googleSource && operation === 'delete') throw new Error('Este evento sai do Google primeiro. Tente de novo.');
  const preview = operation === 'edit' ? {
    ...previewEdit(action, target, parent ? series : undefined, approval, now, calendar),
    calendarId: kind === 'alarm' ? null : approval.calendarId ?? target.calendarId,
  } : undefined;
  if (preview && JSON.stringify(preview) !== approval.editSnapshot) {
    throw new Error('A prévia mudou. Atualize a proposta antes de confirmar.');
  }
  const edited = preview && { ...reviewedProposal(preview, approval.edited, seriesAction && approval.scope === 'this'),
    calendarId: kind === 'alarm' ? null : approval.edited ? calendarId : preview.calendarId };
  if (edited?.kind === 'alarm' && edited.enabled && edited.frequency === 'none' && approval.edited &&
    (edited.startDay !== target.startDay || edited.startTime !== target.startTime || !target.enabled) &&
    +DateTime.fromISO(`${edited.startDay}T${edited.startTime}`, { zone: edited.zone }) <= +now) {
    throw new Error('Escolha um horário futuro para o despertador.');
  }
  if (seriesAction && approval.scope !== 'this' && action.changes?.status) {
    throw new Error('Numa série, o status é de cada dia. Escolha “Este evento”.');
  }
  let toGoogle = false;
  if (seriesAction) {
    const change = { series, original: target, occurrence, scope: approval.scope!, edited, newId,
      keepImportedRepeat: approval.edited?.keepImportedRepeat ?? action.changes?.frequency == null };
    const statusKey = occurrence && onlyStatus(action.changes) ? occurrenceStatusKey(occurrence) : undefined;
    // As in the editor, the series keeps the status of its day: Google has nothing to know.
    if (series.googleSource && statusKey) await changeGoogleSeries(db, { ...change, scope: 'all', edited: { ...occurrenceDraft(target, occurrence),
      occurrenceStatuses: { ...target.occurrenceStatuses, [statusKey]: eventStatus(edited!) } } });
    else if (series.googleSource) toGoogle = await changeGoogleSeries(db, { ...change, edited: { ...edited!, googleNotify: approval.notify } });
    else await applyRecurringMutation(db, change);
  } else if (edited) {
    await writeEntry(db, settleEdit(target, editImportedTiming(target, edited)));
  } else {
    await deleteEntryRow(db, target.id);
  }
  const appliedScope = seriesAction ? scopeLabel[approval.scope!] : '';
  const message = operation === 'delete' ? `${recordLabel[kind]} excluído do Life.` : `${recordLabel[kind]} atualizado no Life${toGoogle ? ' e na fila de envio ao Google Agenda' : ''}.`;
  return { message: appliedScope ? `${message} ${appliedScope}.` : message, entries: edited ? [edited] : undefined, toGoogle };
}
