import type { Database } from './database';
import type { CostRecord } from '../assistant/costs';
import { device } from '../device';
import { type AssistantMessage, type Attachment, canAskAgain, type CardDraft, type ChatDraft, type ChatMemory, type ChatMessage, type ChatScope, emptyDraft, emptyUsage, joinCosts, type Message, type MessageCost, type UserMessage } from '../assistant/history';
import { database, readBetweenWrites, runWrite, writeTransaction } from './connection';

const chatWhere = 'profile = ? AND account = ?';
type ChatRow = { id: number; at: number; body: string };
const chatMessage = ({ id, at, body }: ChatRow): ChatMessage => ({ ...JSON.parse(body) as Message, id, at });

export async function readChatMessage(db: Database, scope: ChatScope, messageId: number) {
  const row = await db.getFirstAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} AND id = ?`,
    scope.profile, scope.account, messageId);
  return row ? chatMessage(row) : undefined;
}

/** Saves a message whose proposal was resolved. The summary that covered it is dropped, so the next one carries the outcome. */
export async function saveResolvedMessage(db: Database, scope: ChatScope, message: ChatMessage) {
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

/** An answer goes on without a word for as long as a silent model is waited for, and a little more. */
const answeringFor = 5 * 60_000;
const answeringHere = ({ tab }: ChatScope) => ({ place: device.place, tab, until: Date.now() + answeringFor });

/** The message sent leaves the draft in the same step, so the app closing meanwhile neither loses it nor brings it twice. */
export async function startChatTurn(scope: ChatScope, user: UserMessage) {
  return writeTransaction(async db => {
    // Named here and not by the table: the phone and the computer can each write one before knowing of the other's.
    const last = await db.getFirstAsync<{ id: number }>('SELECT coalesce(max(id), 0) AS id FROM assistant_messages');
    let id = Math.max(Date.now() * 1000 + Math.floor(Math.random() * 1000), last!.id + 1);
    const insert = async <M extends Message>(message: M): Promise<M & { id: number; at: number }> => {
      const named = { ...message, id: id++, at: Date.now() };
      await db.runAsync('INSERT INTO assistant_messages (id, profile, account, at, body) VALUES (?, ?, ?, ?, ?)',
        named.id, scope.profile, scope.account, named.at, JSON.stringify(message));
      return named;
    };
    const sent = await insert(user);
    const pending = await insert<AssistantMessage>({ role: 'assistant', text: '', status: 'pending', answering: answeringHere(scope) });
    await db.runAsync(`UPDATE assistant_drafts SET message = NULL WHERE ${chatWhere}`, scope.profile, scope.account);
    return { sent, pending };
  });
}

/** The call that was under way when the app closed: its price only comes at the end of it. */
const callLost = (cost?: MessageCost): MessageCost =>
  joinCosts(cost, { model: cost?.model ?? '', effort: cost?.effort ?? null, steps: 1, usage: { ...emptyUsage, cost: null }, total: null });

/** Asks the last message again, in the place of the answer that did not come: the message is the same one, and what was already paid stays. */
export async function restartChatTurn(scope: ChatScope, replyId: number) {
  return writeTransaction(async db => {
    const rows = await db.getAllAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} ORDER BY id DESC LIMIT 2`, scope.profile, scope.account);
    const [reply, sent] = rows.map(chatMessage);
    if (reply?.id !== replyId || reply.role !== 'assistant' || !canAskAgain(reply, scope.tab) || sent?.role !== 'user') throw new Error('Esta mensagem já foi respondida.');
    // One that ended in an error had already saved what it spent.
    const cost = reply.status === 'pending' ? callLost(reply.cost) : reply.cost;
    const body: AssistantMessage = { role: 'assistant', text: '', status: 'pending', answering: answeringHere(scope), ...(cost ? { cost } : {}) };
    const at = Date.now();
    await db.runAsync('UPDATE assistant_messages SET at = ?, body = ? WHERE id = ?', at, JSON.stringify(body), replyId);
    return { sent, pending: { ...body, id: replyId, at } };
  });
}

/** The answer goes on, though it has nothing new to save. */
export const keepAnswering = (scope: ChatScope, id: number) => runWrite(`UPDATE assistant_messages SET body = json_set(body, '$.answering', json(?))
  WHERE ${chatWhere} AND id = ? AND json_extract(body, '$.status') = 'pending'`, JSON.stringify(answeringHere(scope)), scope.profile, scope.account, id);

export async function updateChatReply(scope: ChatScope, message: AssistantMessage & { id: number; at?: number }) {
  const { id, at, ...reply } = message;
  const body: AssistantMessage = { ...reply, answering: reply.status === 'pending' ? answeringHere(scope) : undefined };
  await writeTransaction(async db => {
    await db.runAsync(`UPDATE assistant_messages SET body = ? WHERE ${chatWhere} AND id = ?
      AND coalesce(json_extract(body, '$.action.state'), 'pending') = 'pending'
      AND coalesce(json_extract(body, '$.batch.state'), 'pending') = 'pending'`, JSON.stringify(body), scope.profile, scope.account, id);
    // What the answer spent so far goes to the cost record, which "Nova" keeps, also with the conversation cleared on the other side meanwhile.
    if (body.cost) await db.runAsync(`INSERT INTO assistant_costs (profile, account, message_id, at, model, total)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(profile, account, message_id) DO UPDATE SET at = excluded.at, model = excluded.model, total = excluded.total`,
    scope.profile, scope.account, id, at ?? Date.now(), body.cost.model, body.cost.total ?? body.cost.known ?? null);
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

/**
 * What the conversation has cost so far, and how many answers lack a price: the provider did not say it, or the app closed in the
 * middle of them. `writing` is the answer on its way now, whose price is still to come.
 */
export async function chatCost(scope: ChatScope, writing = 0) {
  const row = await (await database()).getFirstAsync<{ total: number | null; unknown: number | null }>(`SELECT
    sum(coalesce(json_extract(body, '$.cost.total'), json_extract(body, '$.cost.known'))) AS total,
    sum(coalesce(json_extract(body, '$.status') = 'pending' AND id <> ? OR json_type(body, '$.cost.total') = 'null', 0)) AS unknown
    FROM assistant_messages WHERE ${chatWhere}`, writing, scope.profile, scope.account);
  return { total: row?.total ?? 0, unknown: row?.unknown ?? 0 };
}

/** Every answer's cost on this phone, also of conversations already cleared, for the cost control. Whether a price is missing is only in the message. */
export async function assistantCostRecord(scope: ChatScope): Promise<CostRecord[]> {
  return (await database()).getAllAsync<CostRecord>(`SELECT at, model, total, coalesce((SELECT json_type(body, '$.cost.total') = 'null' OR json_extract(body, '$.status') = 'pending'
    FROM assistant_messages WHERE id = message_id), 0) AS partial FROM assistant_costs WHERE ${chatWhere} ORDER BY at`,
    scope.profile, scope.account);
}

export async function saveChatMemory(scope: ChatScope, memory: ChatMemory) {
  // Of a conversation cleared meanwhile on the other side there is nothing to remember.
  await runWrite(`INSERT INTO assistant_memory SELECT profile, account, ?, id FROM assistant_messages WHERE ${chatWhere} AND id = ?
    ON CONFLICT(profile, account) DO UPDATE SET summary = excluded.summary, through_id = excluded.through_id
      WHERE assistant_memory.through_id < excluded.through_id`, memory.summary, scope.profile, scope.account, memory.through);
}

type DraftMessage = Omit<ChatDraft, 'cards'>;
/** Waits for the writes before it, so it never misses the last thing typed. */
export async function readChatDraft(scope: ChatScope): Promise<ChatDraft> {
  const row = await readBetweenWrites(db => db.getFirstAsync<{ message: string | null; cards: string | null }>(
    `SELECT message, cards FROM assistant_drafts WHERE ${chatWhere}`, scope.profile, scope.account));
  return { ...emptyDraft, ...(row?.message ? JSON.parse(row.message) as DraftMessage : {}), cards: row?.cards ? JSON.parse(row.cards) as Record<number, CardDraft> : {} };
}

export async function saveChatDraft(scope: ChatScope, { cards, ...message }: ChatDraft) {
  await runWrite(`INSERT INTO assistant_drafts (profile, account, message, cards) VALUES (?, ?, ?, ?)
    ON CONFLICT(profile, account) DO UPDATE SET message = excluded.message, cards = excluded.cards`,
  scope.profile, scope.account, message.text || message.attachments.length ? JSON.stringify(message) : null, JSON.stringify(cards));
}

/** The files every message of this phone uses, sent or still being written, of all profiles. */
export async function attachmentsInUse() {
  const rows = await (await database()).getAllAsync<{ key: string }>(`SELECT DISTINCT json_extract(item.value, '$.key') AS key
    FROM assistant_messages, json_each(assistant_messages.body, '$.attachments') item
    UNION SELECT json_extract(item.value, '$.key') FROM assistant_drafts, json_each(assistant_drafts.message, '$.attachments') item`);
  return new Set(rows.map(row => row.key));
}

/** The files of the messages already sent, of all profiles, for the phone and the server to have the same ones. */
export async function sentAttachments() {
  return (await database()).getAllAsync<{ key: string; size: number }>(`SELECT DISTINCT json_extract(item.value, '$.key') AS key, json_extract(item.value, '$.size') AS size
    FROM assistant_messages, json_each(assistant_messages.body, '$.attachments') item`);
}

export async function clearAssistantChat(scope: ChatScope) {
  return writeTransaction(async db => {
    const files = await db.getAllAsync<{ body: string }>(`SELECT body FROM assistant_messages WHERE ${chatWhere}
      AND json_array_length(body, '$.attachments') > 0`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_messages WHERE ${chatWhere}`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_memory WHERE ${chatWhere}`, scope.profile, scope.account);
    await db.runAsync(`UPDATE assistant_drafts SET cards = NULL WHERE ${chatWhere}`, scope.profile, scope.account);
    return files.flatMap(({ body }) => (JSON.parse(body) as UserMessage).attachments) as Attachment[];
  });
}
