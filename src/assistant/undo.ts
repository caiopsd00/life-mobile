import type { AlarmActions } from '../alarms/alarmActions';
import { repeats, type Entry } from '../model';
import type { Approval } from './actions';
import type { AssistantMessage, ChatMessage } from './history';

/** A record as an approval found it and as it left it; null where there was none. */
export type RecordChange = { id: string; before: Entry | null; after: Entry | null };

const items = (count: number, one: string, many: string) => count ? [`${count} ${count === 1 ? one : many}`] : [];
/** What went back and what did not, once undone. */
export const undoneText = ({ undone, changed, sent }: { undone: number; changed: number; sent: number }) => [
  undone ? 'Desfeito. Voltou a como estava antes da aprovação.' : 'Nada foi desfeito.',
  ...items(changed, 'item mudou depois da aprovação e ficou como está.', 'itens mudaram depois da aprovação e ficaram como estão.'),
  ...items(sent, 'item já foi ao Google Agenda e não volta.', 'itens já foram ao Google Agenda e não voltam.'),
].join(' ');

/** What "Desfazer" can still bring back from a message, and what already went to Google. */
export function undoReach({ action, batch }: Pick<AssistantMessage, 'action' | 'batch'>) {
  const back = action?.undo ? 1 : batch?.items.filter(item => item.undo).length ?? 0;
  const sent = action?.result?.toGoogle ? 1 : batch?.items.filter(item => item.outcome?.toGoogle).length ?? 0;
  const undone = action?.state === 'undone' || !!batch?.items.some(item => item.outcome?.state === 'undone' || item.outcome?.kept);
  const text = undone || !sent ? undefined : back ? `Desfazer traz de volta ${back === 1 ? '1 item' : `${back} itens`}. ${
    items(sent, 'item já foi ao Google Agenda e não volta.', 'itens já foram ao Google Agenda e não voltam.')[0]}`
    : 'Já foi ao Google Agenda: não dá para desfazer por aqui. Para mudar, use a Agenda.';
  return { back, text };
}

type Edit = { index: number; before: Entry; after: Entry };
/** Without an alarm, every ring that waits is lost, as when the record is deleted. */
const silent = (entry: Entry): Entry => ({ ...entry, kind: 'event', mode: 'silent' });
/** The records an approval changes on their own. The rings of a commitment's series follow its occurrences, as when it is edited. */
export function editsOf({ action, batch }: Pick<AssistantMessage, 'action' | 'batch'>, chosen: number[], target?: Entry, approval?: Approval): Edit[] {
  if (batch) return chosen.flatMap(index => {
    const { operation, before, entry, problem } = batch.items[index]!;
    if (!before || problem || operation === 'edit' && before.kind !== 'alarm' && repeats(before)) return [];
    return [{ index, before, after: operation === 'delete' || !entry ? silent(before) : entry }];
  });
  if (!action || !target || target.googleSource || target.icalParentId || target.kind !== 'alarm' && repeats(target)) return [];
  const after = action.operation === 'delete' ? silent(target) : approval?.edited?.entry ?? (approval?.editSnapshot ? JSON.parse(approval.editSnapshot) as Entry : undefined);
  return after ? [{ index: 0, before: target, after }] : [];
}

/** Snoozes and moved rings an approval took away, by message, until the app closes: Android forgets them then too. */
const waiting = new Map<number, Map<number, () => Promise<void>>>();
const applied = (message: ChatMessage, index: number) => message.role === 'assistant'
  && (message.batch ? message.batch.items[index]?.outcome?.state === 'applied' : message.action?.state === 'confirmed');
const undone = (message: ChatMessage, index: number) => message.role === 'assistant'
  && (message.batch ? message.batch.items[index]?.outcome?.state === 'undone' : message.action?.state === 'undone');

/** Runs an approval as an edit of these records: the rings it takes away wait to be brought back, and return at once where it did not go through. */
export async function keepingRings(edits: Edit[], editingRings: AlarmActions['editingRings'], approve: () => Promise<ChatMessage>) {
  let message!: ChatMessage;
  const back = new Map<number, () => Promise<void>>();
  const run = edits.reduce((next, { index, before, after }) => async () => {
    back.set(index, await editingRings([{ before, after }], next));
  }, async () => { message = await approve(); });
  await run();
  for (const [index, bring] of back) if (!applied(message, index)) { back.delete(index); await bring(); }
  if (back.size) waiting.set(message.id, back);
  return message;
}

/** After "Desfazer" and its new plan, the rings of what went back wait again. */
export async function bringRingsBack(message: ChatMessage) {
  const back = waiting.get(message.id);
  waiting.delete(message.id);
  for (const [index, bring] of back ?? []) if (undone(message, index)) await bring();
}
