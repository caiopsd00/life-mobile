import { device, type Device } from '../device';
import { withoutOrganizer } from '../googleCalendar/rights';
import { onClock, type Entry } from '../model';
import type { AssistantAction, DraftReview } from './actions';
import type { BatchProposal } from './batch';

/**
 * Nothing the user types or the model writes is cut. The conversation is kept lean the way the
 * NexAtlas orchestrator does it: every message since the last summary goes whole, and only when the
 * estimated size passes the trigger are the older messages folded into the summary, keeping the
 * newest ones word for word.
 */
export const compactionTriggerTokens = 32_000;
export const keepRecentTokens = 6_000;
/** Rough size of a photo sent in high detail (the models read up to about 768 × 2048 px). */
export const photoTokens = 1_100;
const charactersPerToken = 4;
export const estimateTokens = (text: string | null | undefined) => text ? Math.ceil(text.length / charactersPerToken) : 0;

/** PDF and Office files carry layout, fonts and pictures: only a small part of their size is text. */
const bytesPerFileToken = 25;
/** Rough size of the documents of a message, which go again with every request until they enter the summary. */
export const documentTokens = (message: Message) => message.role !== 'user' ? 0 : message.attachments.reduce((total, { kind, mime, size }) =>
  kind === 'file' ? total + Math.ceil(size / (/^text\/|\/json$/.test(mime) ? charactersPerToken : bytesPerFileToken)) : total, 0);

/** `tab`: the page it is seen from, on the computer. */
export type ChatScope = { profile: string; account: string; tab?: string };
export type Attachment = { key: string; name: string; mime: string; kind: 'image' | 'file'; size: number };
export type ToolFailureCode = 'MISSING_FIELDS' | 'INVALID_INPUT' | 'INVALID_ACTION' | 'TOOL_RUNTIME';
export type ToolTrace = { name: string; input: unknown; output: { ok: boolean; message: string; code?: ToolFailureCode; missing?: string[]; event?: {
  title: string; startDay: string; endDay: string; startTime: string; endTime: string; allDay: boolean;
} } };
export type Proposal = { entry: Entry; state: 'pending' | 'saved' | 'discarded' };
export type UserMessage = { role: 'user'; text: string; attachments: Attachment[]; dictated?: boolean };
/** Tokens and price of one model call, as OpenRouter reports them; cost is null when it did not say. */
export type Usage = { prompt: number; completion: number; cached: number; cacheWrite: number; reasoning: number; cost: number | null };
/** What an answer cost: every model call of the turn, plus the summary of older messages when one was made. */
export type MessageCost = {
  model: string; effort: string | null; provider?: string; steps: number; usage: Usage; total: number | null;
  /** What the calls with a price add up to, when another one came without it. */
  known?: number;
  compaction?: { model: string; cost: number | null; known?: number; failed?: boolean };
};
export const emptyUsage: Usage = { prompt: 0, completion: 0, cached: 0, cacheWrite: 0, reasoning: 0, cost: 0 };
/** Adds two calls. A call without a reported price makes the total unknown instead of silently lower. */
export function addUsage(total: Usage, step: Usage | undefined): Usage {
  if (!step) return { ...total, cost: null };
  return {
    prompt: total.prompt + step.prompt, completion: total.completion + step.completion, cached: total.cached + step.cached,
    cacheWrite: total.cacheWrite + step.cacheWrite, reasoning: total.reasoning + step.reasoning,
    cost: total.cost === null || step.cost === null ? null : total.cost + step.cost,
  };
}
/** What an answer asked again cost, with what the tries before it had already spent. */
export function joinCosts(before: MessageCost | undefined, now: MessageCost): MessageCost {
  if (!before) return now;
  type Price = { total: number | null; known?: number };
  const join = (a: Price, b: Price) => {
    const known = (a.total ?? a.known ?? 0) + (b.total ?? b.known ?? 0);
    return a.total === null || b.total === null ? { total: null, known: known || undefined } : { total: known, known: undefined };
  };
  const summaries = [before.compaction, now.compaction].filter(item => item !== undefined);
  const summary = summaries.map(({ cost, known }): Price => ({ total: cost, known })).reduce(join, { total: 0 });
  return { ...now, steps: before.steps + now.steps, usage: addUsage(before.usage, now.usage), ...join(before, now),
    ...(summaries.length ? { compaction: { ...summaries[summaries.length - 1], cost: summary.total, known: summary.known } } : {}) };
}
export type AssistantMessage = {
  role: 'assistant'; text: string; status: 'pending' | 'complete' | 'error';
  reasoning?: string; traces?: ToolTrace[]; proposal?: Proposal; action?: AssistantAction; batch?: BatchProposal; error?: string;
  /** What the provider or Android said about the error, in its own words. */
  errorDetail?: string;
  cost?: MessageCost;
  /** While it is pending: who writes it, and until when it is taken as going on without another word from there. */
  answering?: { place: Device['place']; tab?: string; until: number };
};
export function pendingAssistantAction(message: AssistantMessage): AssistantAction | undefined {
  if (message.action) return message.action.state === 'pending' ? message.action : undefined;
  return message.proposal?.state === 'pending'
    ? { kind: 'event', operation: 'create', selector: {}, state: 'pending', entry: message.proposal.entry } : undefined;
}

export type Message = UserMessage | AssistantMessage;
export type ChatMessage = Message & { id: number; at: number };
/** The answer is being written in the other device, or in another page of the computer, right now. Here, whoever writes it knows. */
export const answeredElsewhere = (message: Message, tab = device.tab) => message.role === 'assistant' && message.status === 'pending'
  && !!message.answering && (message.answering.place !== device.place || message.answering.tab !== tab) && message.answering.until > Date.now();
/** Decided before its answer ends, a proposal would be written over by the rest of it. */
export const stillAnswering = 'O Assistente ainda está terminando esta resposta. Espere um instante e tente de novo.';
/** An answer that failed or was interrupted can be asked again, unless something it proposed was already decided. */
export const canAskAgain = (message: Message, tab = device.tab) => message.role === 'assistant' && message.status !== 'complete' && !answeredElsewhere(message, tab)
  && (message.action?.state ?? message.batch?.state ?? 'pending') === 'pending';
/** What the user chose in a card and did not decide yet: the items unmarked in a batch, or a proposal changed in the editor. */
export type CardDraft = { unmarked?: number[]; review?: DraftReview };
/** The message being written and the cards touched, by message. */
export type ChatDraft = { text: string; dictated?: boolean; attachments: Attachment[]; cards: Record<number, CardDraft> };
export const emptyDraft: ChatDraft = { text: '', attachments: [], cards: {} };
export type ChatMemory = { summary: string; through: number };

export function explainToolFailure(trace: ToolTrace): { code?: ToolFailureCode; message: string } | undefined {
  const result = trace.output;
  if (result.ok) return undefined;
  // Recognize the old error in conversations saved before the Android fix.
  if (!result.code && /cannot read (?:property|properties).*includes/i.test(result.message)) {
    return { code: 'TOOL_RUNTIME', message: 'A ferramenta recebeu o pedido, mas uma incompatibilidade do Life no Android impediu a prévia. Tente enviar o mesmo pedido novamente nesta versão.' };
  }
  return { code: result.code, message: result.message };
}

/** How many photos a message carries. */
export const photoCount = (message: Message) => message.role === 'user' ? message.attachments.filter(attachment => attachment.kind === 'image').length : 0;

export function contextText(message: Message): string {
  if (message.role === 'user') {
    const photos = photoCount(message);
    const documents = message.attachments.filter(attachment => attachment.kind === 'file').map(attachment => attachment.name);
    return [message.text,
      photos ? `Fotos desta mensagem: ${photos}${photos > 1 ? ', na ordem em que o usuário escolheu' : ''}.` : '',
      documents.length ? `Arquivos desta mensagem: ${documents.join(', ')}` : ''].filter(Boolean).join('\n');
  }
  const proposal = message.proposal;
  const outcome = proposal ? [
    `Resultado no Life: proposta ${{ pending: 'aguardando confirmação', saved: 'confirmada e salva pelo usuário', discarded: 'descartada pelo usuário' }[proposal.state]}.`,
    `${proposal.entry.title}, ${proposal.entry.startDay} ${proposal.entry.startTime} até ${proposal.entry.endDay} ${proposal.entry.endTime}${proposal.entry.allDay ? ' (dia inteiro)' : ''}.`,
  ].join(' ') : '';
  const action = message.action;
  const actionStatus = action ? `Estado da ação no Life: ${{
    pending: 'aguardando confirmação', confirmed: 'confirmada e executada', denied: 'negada pelo usuário', undone: 'executada e depois desfeita pelo usuário',
  }[action.state]}.` : '';
  const batch = message.batch;
  const batchStatus = batch ? [`Proposta em lote no Life: ${{
    pending: 'aguardando aprovação do usuário', confirmed: batch.result ?? 'aprovada', denied: 'recusada pelo usuário; nada foi alterado',
  }[batch.state]}`, ...batch.items.map(item => {
    const saved = item.entry ?? item.before;
    const entry = saved && onClock(saved);
    const label = `${{ create: 'criar', edit: 'editar', delete: 'excluir' }[item.operation]} ${entry ? `“${entry.title}” ${entry.startDay} ${entry.startTime}` : item.targetId ?? ''}`;
    const state = item.problem ? `bloqueado: ${withoutOrganizer(item.problem)}` : item.outcome ? { applied: 'aplicado', skipped: 'não aprovado', failed: `falhou: ${item.outcome.message}`, undone: 'aplicado e depois desfeito pelo usuário' }[item.outcome.state] : '';
    return `- ${label}${state ? ` (${state})` : ''}`;
  })].join('\n') : '';
  const failures = message.traces?.flatMap(trace => {
    const failure = explainToolFailure(trace);
    return failure ? [`Resultado da ferramenta ${trace.name} no Life: ${failure.message}`] : [];
  }) ?? [];
  return [message.text, outcome, actionStatus, batchStatus, ...failures].filter(Boolean).join('\n');
}
