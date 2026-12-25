import type * as SQLite from 'expo-sqlite';
import { applyOrder } from '../assistant/batch';
import type { ChatScope } from '../assistant/history';
import { undoneText } from '../assistant/undo';
import { readChatMessage, saveResolvedMessage } from './assistantChat';
import { putBack, type RecordChange, trackChange } from './changeUndo';
import { writeTransaction } from './connection';

/** The way back from what was approved in the chat, for what stayed only in the Life. */

/** Makes an approved change and gives what it touched, to go back to; nothing when something of it goes to Google. */
export async function tracked<T extends { toGoogle?: boolean }>(db: SQLite.SQLiteDatabase, targetId: string | undefined, change: () => Promise<T>): Promise<T & { undo?: RecordChange[] }> {
  const { result, changes } = await trackChange(db, targetId, change);
  return { ...result, ...(changes.length && !result.toGoogle ? { undo: changes } : {}) };
}

/** Undoes what was approved in a message, the last change first. What went to Google stays, and so does what changed afterwards. */
export async function undoApproval(scope: ChatScope, messageId: number) {
  return writeTransaction(async db => {
    const message = await readChatMessage(db, scope, messageId);
    if (message?.role !== 'assistant') throw new Error('Esta mensagem não existe mais.');
    const { action, batch } = message;
    if (action?.undo) {
      const { undo, ...rest } = action;
      const done = await putBack(db, undo);
      message.action = { ...rest, ...(done ? { state: 'undone' as const } : {}), result: { ...rest.result, message: undoneText({ undone: done ? 1 : 0, changed: done ? 0 : 1, sent: 0 }), ...(done ? { entries: undefined } : {}) } };
    } else if (batch?.items.some(item => item.undo)) {
      const items = [...batch.items];
      for (const index of applyOrder(items).reverse()) {
        const { undo, ...item } = items[index]!;
        if (!undo) continue;
        items[index] = { ...item, outcome: await putBack(db, undo) ? { state: 'undone', message: 'Desfeito.' }
          : { ...item.outcome!, message: 'Mudou depois da aprovação e ficou como está.', kept: true } };
      }
      const count = (test: (outcome: NonNullable<typeof items[number]['outcome']>) => unknown) => items.filter(item => item.outcome && test(item.outcome)).length;
      message.batch = { ...batch, items, result: undoneText({ undone: count(({ state }) => state === 'undone'), changed: count(({ kept }) => kept), sent: count(({ toGoogle }) => toGoogle) }) };
    } else throw new Error('Não há mais o que desfazer aqui.');
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}
