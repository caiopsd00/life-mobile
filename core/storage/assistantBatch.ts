import type { Database } from './database';
import { DateTime } from 'luxon';
import { validateActionEntry } from '../assistant/actions';
import { applyOrder, asProposed, keptBecause, type BatchItem } from '../assistant/batch';
import { answeredElsewhere, type ChatScope, stillAnswering } from '../assistant/history';
import { withSeriesPreferences } from '../googleCalendar/update';
import { atPhoneZone, type Entry, repeats } from '../model';
import { sameValue } from '../model/joinEdits';
import { settleEdit } from '../model/edits';
import { editImportedTiming } from '../model/icalSchedule';
import { partStart } from '../model/recurringEvents';
import { errorMessage } from '../shared/text';
import { readChatMessage, saveResolvedMessage } from './assistantChat';
import { assistantRow, calendarExists, createApproved } from './assistantRows';
import { tracked } from './assistantUndo';
import { writeTransaction } from './connection';
import { decodeEntry } from './entries';
import { deleteLocalEntry, readSeries, updateEntryBody } from './entryRows';
import { writeEntry } from './entryWrites';
import { applyRecurringMutation } from './recurringWrites';

/**
 * Applies the items of an assistant batch the user approved in the chat, each in its own savepoint: an item whose
 * record changed since the proposal, or that fails, is reported and leaves the others intact. Commitments in a
 * Google agenda go to the outbox only here, after the approval.
 */
export async function resolveAssistantBatch(scope: ChatScope, messageId: number, approved: number[] | null) {
  return writeTransaction(async db => {
    const message = await readChatMessage(db, scope, messageId);
    const batch = message?.role === 'assistant' ? message.batch : undefined;
    if (!message || message.role !== 'assistant' || !batch || batch.state !== 'pending') throw new Error('Esta proposta já foi resolvida.');
    if (answeredElsewhere(message, scope.tab)) throw new Error(stillAnswering);
    if (!approved) {
      message.batch = { ...batch, state: 'denied', result: 'Proposta recusada. Nada foi alterado.' };
    } else {
      const chosen = new Set(approved);
      const outcomes: NonNullable<BatchItem['outcome']>[] = [];
      const kept = (item: BatchItem) => keptBecause(item, batch.items, (_, index) => outcomes[index].state === 'applied',
        (created, index) => !!created.problem || outcomes[index].state === 'failed');
      const undo: BatchItem['undo'][] = [];
      for (const index of applyOrder(batch.items)) {
        const item = batch.items[index];
        if (!chosen.has(index) || item.problem) { outcomes[index] = { state: 'skipped' }; continue; }
        const message = kept(item);
        if (message) { outcomes[index] = { state: 'skipped', message }; continue; }
        await db.execAsync('SAVEPOINT assistant_item;');
        try {
          const done = await tracked(db, item.targetId, () => applyBatchItem(db, item));
          await db.execAsync('RELEASE assistant_item;');
          outcomes[index] = { state: 'applied', message: done.message, ...(done.toGoogle ? { toGoogle: true } : {}) };
          undo[index] = done.undo;
        } catch (error) {
          await db.execAsync('ROLLBACK TO assistant_item; RELEASE assistant_item;');
          outcomes[index] = { state: 'failed', message: errorMessage(error, 'Falha ao salvar.') };
        }
      }
      const items = batch.items.map((item, index) => ({ ...item, outcome: outcomes[index], ...(undo[index] ? { undo: undo[index] } : {}) }));
      const applied = items.filter(item => item.outcome.state === 'applied').length;
      const failed = items.filter(item => item.outcome.state === 'failed').length;
      message.batch = { ...batch, state: 'confirmed', items,
        result: [`${applied} de ${items.length} ${items.length === 1 ? 'item aplicado' : 'itens aplicados'}.`, failed ? `${failed} com falha.` : ''].filter(Boolean).join(' ') };
    }
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

/** What Google and the sending to it write in a record by themselves. */
const written = ['googleDetails', 'googlePush', 'googlePending', 'googleMeetStatus'];
/** Whether a record is still what the proposal showed. By its content, as the proposal can come from the other device, where the changes have other numbers. */
const sameContent = (a: Entry, b: Entry) => {
  const [one, other] = [a, b].map(entry => Object.fromEntries(Object.entries(entry).filter(([key]) => !written.includes(key))));
  return sameValue(one, other);
};

/** An alarm that rings once must still have its time ahead when it is approved. */
function checkAhead(alarm: Entry) {
  if (alarm.enabled && alarm.frequency === 'none' && +DateTime.fromISO(`${alarm.startDay}T${alarm.startTime}`, { zone: alarm.zone }) <= Date.now()) {
    throw new Error('O horário desta proposta já passou. Peça de novo com outro horário.');
  }
}

async function applyBatchItem(db: Database, item: BatchItem): Promise<{ message: string; toGoogle?: boolean }> {
  if (item.operation === 'create') {
    const entry = validateActionEntry(item.entry!);
    if (entry.kind === 'alarm') {
      checkAhead(entry);
      await createApproved(db, { ...entry, calendarId: null });
      return { message: 'Despertador criado.' };
    }
    if (!entry.calendarId || !await calendarExists(db, entry.calendarId)) throw new Error('A agenda não está mais disponível.');
    const toGoogle = await createApproved(db, entry);
    return { message: toGoogle ? 'Criado no Life e na fila de envio ao Google Agenda.' : 'Criado no Life.', toGoogle };
  }
  const current = item.targetId ? await assistantRow(db, item.targetId) : undefined;
  const target = current && decodeEntry(current);
  const shown = target && (item.operation === 'edit' && target.kind !== 'alarm' ? asProposed(target) : target);
  if (!target || !shown || !item.before || !sameContent(shown, atPhoneZone(item.before))) throw new Error('O registro mudou depois da proposta. Peça uma nova proposta.');
  if (item.operation === 'delete') {
    if (target.googleSource || target.googlePending) throw new Error('Exclua este evento na Agenda do Life ou no Google Agenda.');
    await deleteLocalEntry(db, target.id);
    return { message: 'Excluído do Life.' };
  }
  const entry = editImportedTiming(target, validateActionEntry({ ...item.entry!, id: target.id, calendarId: target.kind === 'alarm' ? null : item.entry!.calendarId }));
  if (target.kind === 'alarm' && (entry.startDay !== target.startDay || entry.startTime !== target.startTime || !target.enabled)) checkAhead(entry);
  if (target.kind !== 'alarm' && repeats(target)) {
    if (!target.googleSource && !target.googlePending) {
      // The whole series, as "todos os eventos": days left out stay out and the ones moved on their own go along.
      const keepImportedRepeat = (['frequency', 'interval', 'weekdays', 'until'] as const).every(key => JSON.stringify(entry[key]) === JSON.stringify(target[key]));
      await applyRecurringMutation(db, { series: target, original: target, occurrence: partStart(target), scope: 'all', edited: item.entry!, keepImportedRepeat });
      return { message: 'Atualizado no Life.' };
    }
    const { children } = await readSeries(db, target.id, target.googleSource ?? null);
    for (const child of children) await updateEntryBody(db, withSeriesPreferences(child, entry, target));
  }
  // For a Google event, writeEntry keeps the fields only Google changes; notifications and color go to Google.
  const pushed = await writeEntry(db, settleEdit(target, entry));
  if (!target.googleSource) return { message: 'Atualizado no Life.', toGoogle: pushed };
  return { message: pushed ? 'Salvo no Life e na fila de envio ao Google Agenda.' : 'Ajustes do Life salvos. O Google Agenda não precisou mudar.', toGoogle: pushed };
}
