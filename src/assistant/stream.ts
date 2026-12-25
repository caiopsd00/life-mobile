import { errorMessage } from '../shared/text';
import type { Usage } from './history';

export type ResponseDelta = { kind: 'reasoning' | 'text'; delta: string };
export type ToolCall = { id: string; name: string; arguments: string };
type Detail = Record<string, unknown>;
/** The assistant turn as it goes back to the model: text, tool calls and the reasoning blocks, unchanged. */
export type AssistantTurn = {
  role: 'assistant'; content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  reasoning_details?: Detail[];
};
/** Why there is no answer and what to do about it, as the user reads it; `detail` is what the provider or Android said, for the details. */
export class AnswerError extends Error {
  readonly detail?: string;
  constructor(message: string, detail?: string) {
    super(message);
    this.detail = detail || undefined;
  }
}
export const savedMessage = 'Sua mensagem está guardada.';
/** An answer that began and did not finish: what it spent, when the provider said, and whether asking again could end otherwise. */
export class InterruptedAnswer extends AnswerError {
  readonly usage?: Usage;
  readonly repeatable: boolean;
  constructor(message: string, usage?: Usage, repeatable = true, detail?: string) {
    super(message, detail);
    this.usage = usage;
    this.repeatable = repeatable;
  }
}
export type StepResult = {
  text: string; reasoning: string; calls: ToolCall[]; message: AssistantTurn;
  usage?: Usage; model?: string; provider?: string;
};

const droppedConnection = `A conexão caiu no meio da resposta. ${savedMessage}`;

type Chunk = {
  model?: string; provider?: string; error?: { message?: unknown };
  usage?: {
    prompt_tokens?: number; completion_tokens?: number; cost?: number | null;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  choices?: { finish_reason?: string | null; delta?: {
    content?: string | null; reasoning?: string | null; reasoning_details?: Detail[];
    tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
  } }[];
};

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const readUsage = (usage: NonNullable<Chunk['usage']>): Usage => ({
  prompt: count(usage.prompt_tokens), completion: count(usage.completion_tokens),
  cached: count(usage.prompt_tokens_details?.cached_tokens), cacheWrite: count(usage.prompt_tokens_details?.cache_write_tokens),
  reasoning: count(usage.completion_tokens_details?.reasoning_tokens),
  cost: typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null,
});

/** Streamed reasoning blocks arrive in pieces that share an index; the text pieces are joined in order. */
function mergeDetail(blocks: Detail[], piece: Detail, position: number) {
  const index = typeof piece.index === 'number' ? piece.index : position;
  const current = blocks.find(block => block.index === index);
  if (!current) { blocks.push({ ...piece, index }); return; }
  for (const [key, value] of Object.entries(piece)) {
    if (value === null || value === undefined) continue;
    current[key] = ['text', 'summary', 'data'].includes(key) && typeof current[key] === 'string' && typeof value === 'string'
      ? current[key] + value : value;
  }
}
const visibleReasoning = (piece: Detail) =>
  piece.type === 'reasoning.summary' && typeof piece.summary === 'string' ? piece.summary
    : piece.type === 'reasoning.text' && typeof piece.text === 'string' ? piece.text : '';

/**
 * Reads a streamed chat completion of any size: only the event being received is kept as text, so a long
 * batch, many tool calls or a long reasoning never need a cap. The usage with the price comes in the last event, also of an
 * answer that was cut. `onData` hears of everything that arrives, even what has nothing to show yet.
 */
export async function readChatStream(body: ReadableStream<Uint8Array>, onDelta?: (delta: ResponseDelta) => void, onData?: () => void): Promise<StepResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  let reasoning = '';
  let detailed = false;
  let finished = false;
  let done = false;
  /** Why the model stopped before the end; the same request would stop again. */
  let cut: string | undefined;
  const details: Detail[] = [];
  const calls: { id: string; name: string; arguments: string }[] = [];
  const result: Partial<StepResult> = {};

  function consume(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data) return;
    if (data === '[DONE]') { done = true; return; }
    let chunk: Chunk;
    try { chunk = JSON.parse(data); }
    catch { throw new InterruptedAnswer(`A resposta do modelo veio incompleta. ${savedMessage}`, result.usage); }
    if (chunk.usage) result.usage = readUsage(chunk.usage);
    const choice = chunk.choices?.[0];
    if (chunk.error || choice?.finish_reason === 'error') {
      throw new InterruptedAnswer(`O provedor do modelo falhou no meio da resposta. ${savedMessage}`, result.usage, true,
        typeof chunk.error?.message === 'string' ? chunk.error.message : undefined);
    }
    if (chunk.model) result.model = chunk.model;
    if (chunk.provider) result.provider = chunk.provider;
    const delta = choice?.delta;
    if (delta) {
      if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
        detailed = true;
        delta.reasoning_details.forEach((piece, position) => {
          if (!piece || typeof piece !== 'object') return;
          mergeDetail(details, piece, details.length + position);
          const shown = visibleReasoning(piece);
          if (shown) { reasoning += shown; onDelta?.({ kind: 'reasoning', delta: shown }); }
        });
      } else if (!detailed && typeof delta.reasoning === 'string' && delta.reasoning) {
        reasoning += delta.reasoning;
        onDelta?.({ kind: 'reasoning', delta: delta.reasoning });
      }
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        onDelta?.({ kind: 'text', delta: delta.content });
      }
      for (const [position, piece] of (delta.tool_calls ?? []).entries()) {
        const index = typeof piece.index === 'number' ? piece.index : position;
        const call = calls[index] ??= { id: '', name: '', arguments: '' };
        if (piece.id) call.id = piece.id;
        if (piece.function?.name) call.name = call.name && call.name !== piece.function.name ? call.name + piece.function.name : piece.function.name;
        if (piece.function?.arguments) call.arguments += piece.function.arguments;
      }
    }
    const reason = choice?.finish_reason;
    if (reason) {
      if (reason === 'length') cut = 'O modelo chegou ao limite de tamanho e parou no meio da resposta. Tente um nível de raciocínio menor ou outro modelo.';
      if (reason === 'content_filter') cut = 'O provedor do modelo recusou o pedido pelo filtro de conteúdo. Escreva de outro jeito ou escolha outro modelo.';
      finished = true;
    }
  }

  /** After the end of the answer only its price was missing: whatever breaks then does not throw it away nor pay for it again. */
  const receive = (frame: string) => { try { consume(frame); } catch (error) { if (!finished) throw error; } };

  try {
    while (!done) {
      const chunk = await reader.read().catch((error: unknown) => {
        if (finished) return { done: true as const, value: undefined };
        // The connection fell, or the user stopped: what was spent so far is still spent.
        throw new InterruptedAnswer(droppedConnection, result.usage, true, errorMessage(error, String(error)));
      });
      if (chunk.done) break;
      onData?.();
      pending += decoder.decode(chunk.value, { stream: true });
      let match: RegExpExecArray | null;
      while (!done && (match = /\r?\n\r?\n/.exec(pending))) {
        receive(pending.slice(0, match.index));
        pending = pending.slice(match.index + match[0].length);
      }
    }
    if (!done) receive(pending + decoder.decode());
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  if (cut) throw new InterruptedAnswer(cut, result.usage, false);
  if (!finished) throw new InterruptedAnswer(droppedConnection, result.usage);
  const toolCalls = calls.filter(Boolean);
  const message: AssistantTurn = {
    role: 'assistant', content: text || null,
    ...(toolCalls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments } })) } : {}),
    ...(details.length ? { reasoning_details: details } : {}),
  };
  return { ...result, text: text.trim(), reasoning: reasoning.trim(), calls: toolCalls, message };
}
