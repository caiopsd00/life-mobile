import type * as SQLite from 'expo-sqlite';
import { validateActionEntry } from '../assistant/actions';
import type { BatchItem } from '../assistant/batch';
import type { ChatScope } from '../assistant/history';
import { errorMessage } from '../shared/text';
import { readChatMessage, saveResolvedMessage } from './assistantChat';
import { assistantRow, calendarExists, createApproved } from './assistantRows';
import { writeTransaction } from './connection';
import { decodeEntry } from './entries';
import { deleteLocalEntry } from './entryRows';
import { writeEntry } from './entryWrites';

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
    if (!approved) {
      message.batch = { ...batch, state: 'denied', result: 'Proposta recusada. Nada foi alterado.' };
    } else {
      const chosen = new Set(approved);
      const items = [];
      for (const [index, item] of batch.items.entries()) {
        if (!chosen.has(index) || item.problem) {
          items.push({ ...item, outcome: { state: 'skipped' as const } });
          continue;
        }
        await db.execAsync('SAVEPOINT assistant_item;');
        try {
          const message = await applyBatchItem(db, item);
          await db.execAsync('RELEASE assistant_item;');
          items.push({ ...item, outcome: { state: 'applied' as const, message } });
        } catch (error) {
          await db.execAsync('ROLLBACK TO assistant_item; RELEASE assistant_item;');
          items.push({ ...item, outcome: { state: 'failed' as const, message: errorMessage(error, 'Falha ao salvar.') } });
        }
      }
      const applied = items.filter(item => item.outcome.state === 'applied').length;
      const failed = items.filter(item => item.outcome.state === 'failed').length;
      message.batch = { ...batch, state: 'confirmed', items,
        result: [`${applied} de ${items.length} ${items.length === 1 ? 'item aplicado' : 'itens aplicados'}.`, failed ? `${failed} com falha.` : ''].filter(Boolean).join(' ') };
    }
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

async function applyBatchItem(db: SQLite.SQLiteDatabase, item: BatchItem) {
  if (item.operation === 'create') {
    const entry = validateActionEntry(item.entry!);
    if (entry.kind === 'alarm') {
      await createApproved(db, { ...entry, calendarId: null });
      return 'Despertador criado.';
    }
    if (!entry.calendarId || !await calendarExists(db, entry.calendarId)) throw new Error('A agenda não está mais disponível.');
    return await createApproved(db, entry) ? 'Criado no Life e na fila de envio ao Google Agenda.' : 'Criado no Life.';
  }
  const current = item.targetId ? await assistantRow(db, item.targetId) : undefined;
  if (!current || current.revision !== item.targetRevision) throw new Error('O registro mudou depois da proposta. Peça uma nova proposta.');
  const target = decodeEntry(current);
  if (item.operation === 'delete') {
    if (target.googleSource || target.googlePending) throw new Error('Exclua este evento pelo Google Agenda.');
    await deleteLocalEntry(db, target.id);
    return 'Excluído do Life.';
  }
  const entry = validateActionEntry({ ...item.entry!, id: target.id, calendarId: target.kind === 'alarm' ? null : item.entry!.calendarId });
  // For a Google event, writeEntry keeps the fields only Google changes; notifications and color go to Google.
  const pushed = await writeEntry(db, entry);
  if (!target.googleSource) return 'Atualizado no Life.';
  return pushed ? 'Salvo no Life e na fila de envio ao Google Agenda.' : 'Ajustes do Life salvos. O Google Agenda não precisou mudar.';
}
