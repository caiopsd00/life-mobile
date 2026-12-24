import type * as SQLite from 'expo-sqlite';
import type { CostRecord } from '../assistant/costs';
import type { AssistantMessage, Attachment, ChatMemory, ChatMessage, ChatScope, Message, UserMessage } from '../assistant/history';
import { database, runWrite, writeTransaction } from './connection';

const chatWhere = 'profile = ? AND account = ?';
type ChatRow = { id: number; at: number; body: string };
const chatMessage = ({ id, at, body }: ChatRow): ChatMessage => ({ ...JSON.parse(body) as Message, id, at });

export async function readChatMessage(db: SQLite.SQLiteDatabase, scope: ChatScope, messageId: number) {
  const row = await db.getFirstAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} AND id = ?`,
    scope.profile, scope.account, messageId);
  return row ? chatMessage(row) : undefined;
}

/** Saves a message whose proposal was resolved. The summary that covered it is dropped, so the next one carries the outcome. */
export async function saveResolvedMessage(db: SQLite.SQLiteDatabase, scope: ChatScope, message: ChatMessage) {
  const { id, at: _at, ...body } = message;
  await db.runAsync(`UPDATE assistant_messages SET body = ? WHERE ${chatWhere} AND id = ?`, JSON.stringify(body), scope.profile, scope.account, id);
  await db.runAsync(`DELETE FROM assistant_memory WHERE ${chatWhere} AND through_id >= ?`, scope.profile, scope.account, id);
}

export async function readChatPage(scope: ChatScope, before?: number) {
  const rows = await (await database()).getAllAsync<ChatRow>(
    `SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} ${before === undefined ? '' : 'AND id < ?'} ORDER BY id DESC LIMIT 31`,
    scope.profile, scope.account, ...(before === undefined ? [] : [before]));
  return { messages: rows.slice(0, 30).map(chatMessage), hasMore: rows.length > 30 };
}

export async function startChatTurn(scope: ChatScope, user: UserMessage) {
  return writeTransaction(async db => {
    const insert = async <M extends Message>(message: M): Promise<M & { id: number; at: number }> => {
      const at = Date.now();
      const result = await db.runAsync('INSERT INTO assistant_messages (profile, account, at, body) VALUES (?, ?, ?, ?)',
        scope.profile, scope.account, at, JSON.stringify(message));
      return { ...message, id: result.lastInsertRowId, at };
    };
    const sent = await insert(user);
    const pending = await insert<AssistantMessage>({ role: 'assistant', text: '', status: 'pending' });
    return { sent, pending };
  });
}

export async function updateChatReply(scope: ChatScope, message: AssistantMessage & { id: number; at?: number }) {
  const { id, at: _at, ...body } = message;
  await writeTransaction(async db => {
    await db.runAsync(`UPDATE assistant_messages SET body = ? WHERE ${chatWhere} AND id = ?
      AND coalesce(json_extract(body, '$.action.state'), 'pending') = 'pending'
      AND coalesce(json_extract(body, '$.batch.state'), 'pending') = 'pending'`, JSON.stringify(body), scope.profile, scope.account, id);
    // What the answer spent so far goes to the cost record, which "Nova" keeps.
    if (body.cost) await db.runAsync(`INSERT INTO assistant_costs (profile, account, message_id, at, model, total)
      SELECT profile, account, id, at, ?, ? FROM assistant_messages WHERE ${chatWhere} AND id = ?
      ON CONFLICT(profile, account, message_id) DO UPDATE SET model = excluded.model, total = excluded.total`,
    body.cost.model, body.cost.total ?? body.cost.known ?? null, scope.profile, scope.account, id);
  });
}

/**
 * Every finished message after the last summary, oldest first: the assistant decides what to fold, by size. An answer that
 * failed still counts when its proposal was decided, or the model would propose again what the user already approved.
 */
export async function chatContext(scope: ChatScope, through: number) {
  const db = await database();
  const memory = await db.getFirstAsync<ChatMemory>(`SELECT summary, through_id AS through FROM assistant_memory WHERE ${chatWhere}`,
    scope.profile, scope.account);
  const rows = await db.getAllAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages
    WHERE ${chatWhere} AND id > ? AND id <= ? AND (json_extract(body, '$.role') = 'user' OR json_extract(body, '$.status') = 'complete'
      OR coalesce(json_extract(body, '$.batch.state'), json_extract(body, '$.action.state'), 'pending') <> 'pending')
    ORDER BY id`, scope.profile, scope.account, memory?.through ?? 0, through);
  return { recent: rows.map(chatMessage), memory: memory ?? { summary: '', through: 0 } };
}

/** What the conversation has cost so far, and how many answers came without a price from the provider. */
export async function chatCost(scope: ChatScope) {
  const row = await (await database()).getFirstAsync<{ total: number | null; unknown: number | null }>(`SELECT
    sum(coalesce(json_extract(body, '$.cost.total'), json_extract(body, '$.cost.known'))) AS total,
    sum(json_type(body, '$.cost') IS NOT NULL AND json_type(body, '$.cost.total') = 'null') AS unknown
    FROM assistant_messages WHERE ${chatWhere}`, scope.profile, scope.account);
  return { total: row?.total ?? 0, unknown: row?.unknown ?? 0 };
}

/** Every answer's cost on this phone, also of conversations already cleared, for the cost control. Whether a price is missing is only in the message. */
export async function assistantCostRecord(scope: ChatScope): Promise<CostRecord[]> {
  return (await database()).getAllAsync<CostRecord>(`SELECT at, model, total, coalesce((SELECT json_type(body, '$.cost.total') = 'null'
    FROM assistant_messages WHERE id = message_id), 0) AS partial FROM assistant_costs WHERE ${chatWhere} ORDER BY at`,
    scope.profile, scope.account);
}

export async function saveChatMemory(scope: ChatScope, memory: ChatMemory) {
  await runWrite(`INSERT INTO assistant_memory VALUES (?, ?, ?, ?)
    ON CONFLICT(profile, account) DO UPDATE SET summary = excluded.summary, through_id = excluded.through_id
      WHERE assistant_memory.through_id < excluded.through_id`, scope.profile, scope.account, memory.summary, memory.through);
}

/** The files every message of this phone uses, of all profiles. */
export async function attachmentsInUse() {
  const rows = await (await database()).getAllAsync<{ key: string }>(`SELECT DISTINCT json_extract(item.value, '$.key') AS key
    FROM assistant_messages, json_each(assistant_messages.body, '$.attachments') item`);
  return new Set(rows.map(row => row.key));
}

export async function clearAssistantChat(scope: ChatScope) {
  return writeTransaction(async db => {
    const files = await db.getAllAsync<{ body: string }>(`SELECT body FROM assistant_messages WHERE ${chatWhere}
      AND json_array_length(body, '$.attachments') > 0`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_messages WHERE ${chatWhere}`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_memory WHERE ${chatWhere}`, scope.profile, scope.account);
    return files.flatMap(({ body }) => (JSON.parse(body) as UserMessage).attachments) as Attachment[];
  });
}
