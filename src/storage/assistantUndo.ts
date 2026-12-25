import type * as SQLite from 'expo-sqlite';
import { applyOrder } from '../assistant/batch';
import type { ChatScope } from '../assistant/history';
import { undoneText, type RecordChange } from '../assistant/undo';
import { type Entry, repeats } from '../model';
import { moveDays, takeOver } from '../shared/takenOver';
import { readChatMessage, saveResolvedMessage } from './assistantChat';
import { calendarExists } from './assistantRows';
import { writeTransaction } from './connection';
import { deleteEntryRow, insertEntry } from './entryRows';

/** The way back from what was approved in the chat, for what stayed only in the Life. */

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Makes an approved change and gives the records it touched, as they were and as they are now; none when something of it goes
 * to Google. `targetId`: the record it is about, whose whole series can change along.
 */
export async function tracked<T extends { toGoogle?: boolean }>(db: SQLite.SQLiteDatabase, targetId: string | undefined, change: () => Promise<T>): Promise<T & { undo?: RecordChange[] }> {
  const rows = await db.getAllAsync<{ id: string; body: string }>(`WITH root AS (SELECT coalesce(json_extract(body, '$.icalParentId'), id) AS id FROM entries WHERE id = ?)
    SELECT e.id, e.body FROM entries e JOIN root ON e.id IN (root.id, ?) OR json_extract(e.body, '$.icalParentId') = root.id`, targetId ?? null, targetId ?? null);
  const before = new Map(rows.map(({ id, body }) => [id, JSON.parse(body) as Entry]));
  const last = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;
  const result = await change();
  if (result.toGoogle) return result;
  const changed = await db.getAllAsync<{ id: string; body: string | null }>(`SELECT ch.id, e.body FROM agenda_entry_changes ch
    LEFT JOIN entries e ON e.id = ch.id WHERE ch.revision > ?`, last);
  const undo = changed.map(({ id, body }): RecordChange => ({ id, before: before.get(id) ?? null, after: body === null ? null : JSON.parse(body) as Entry }))
    .filter(row => !same(row.before, row.after));
  return { ...result, ...(undo.length ? { undo } : {}) };
}

/** What a record goes back to; undefined when it changed after the approval and has to stay as it is. */
async function reverted(db: SQLite.SQLiteDatabase, { id, before, after }: RecordChange): Promise<{ current: Entry | null; entry: Entry | null } | undefined> {
  const row = await db.getFirstAsync<{ body: string; sending: number }>(`SELECT body, EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id) AS sending
    FROM entries WHERE id = ?`, id);
  const current = row ? JSON.parse(row.body) as Entry : null;
  if (current && before && after?.googleSource) {
    // Only the Life's own settings changed; Google goes on changing the rest.
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !same(before[key as keyof Entry], after[key as keyof Entry])) as (keyof Entry)[];
    if (keys.some(key => !same(current[key], after[key]))) return;
    return { current, entry: { ...current, ...Object.fromEntries(keys.map(key => [key, before[key]])) } };
  }
  if (!same(current, after) || row?.sending) return;
  if (before?.calendarId && !await calendarExists(db, before.calendarId)) return;
  return { current, entry: before };
}

/** Puts every record of a change back, or none of them. */
async function putBack(db: SQLite.SQLiteDatabase, changes: RecordChange[]) {
  const steps = [];
  for (const change of changes) {
    const step = await reverted(db, change);
    if (!step) return false;
    steps.push({ id: change.id, ...step });
  }
  for (const { id, current, entry } of steps) {
    if (!entry) await deleteEntryRow(db, id);
    else if (!current) await insertEntry(db, entry);
    else await db.runAsync('UPDATE entries SET calendar_id = ?, body = ? WHERE id = ?', entry.calendarId, JSON.stringify(entry), id);
  }
  // What waits in Android goes back with the occurrences: from a new part or a day kept apart to their series.
  const series = steps.find(({ current, entry }) => current && entry && repeats(entry));
  if (series) {
    const parts = steps.flatMap(({ id, entry }) => entry ? [] : [id]);
    if (parts.length) takeOver(series.id, parts);
    if (series.current!.startDay !== series.entry!.startDay) moveDays(series.id);
  }
  return true;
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
