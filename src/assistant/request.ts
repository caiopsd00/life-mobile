import { fetch } from 'expo/fetch';
import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { creationDefaults } from '../settings/creationDefaults';
import {
  chatContext, loadAssistantRecords, loadDisplaySettings, loadEntriesBetween, loadOverview, loadStandaloneAlarms, saveChatMemory,
} from '../storage';
import { invalidInputMessage } from './actions';
import { describeCalendars, freeTime, searchAgenda, searchRange, type FreeTimeInput, type SearchInput } from './agendaRead';
import { batchTargets, prepareBatch } from './batch';
import { readTools } from './eventTool';
import { readAssistantLookups } from './readPreference';
import { encodeAttachment } from './attachments';
import {
  answerChat, compactConversation, contextTokens, splitForCompaction, type AgendaTools, type ChatProgress, type Meter, type Request, type Respond,
} from './chat';
import { compactionTriggerTokens, type AssistantMessage, type ChatScope } from './history';
import { readApiKey } from './keys';
import { shortModel } from './models';
import { openRouterUrl } from './openrouter';
import { readSettings, type ModelChoice } from './settings';
import { readChatStream } from './stream';

class ResponseError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

async function responseError(response: Response, model: string, zdr: boolean) {
  const payload = await response.json().catch(() => undefined) as { error?: { message?: unknown } } | undefined;
  const detail = typeof payload?.error?.message === 'string' && payload.error.message ? payload.error.message : '';
  const name = shortModel(model);
  const message = response.status === 401 ? 'O OpenRouter recusou a chave. Confira a chave nas configurações do Assistente.'
    : response.status === 402 ? 'Acabaram os créditos do OpenRouter ou o limite desta chave. Adicione créditos ou aumente o limite da chave no site.'
    : response.status === 403 ? `O provedor bloqueou este pedido pela moderação${detail ? `: ${detail}` : '.'}`
    : response.status === 404 ? `Nenhum provedor atende o ${name}${zdr ? ' com retenção zero (ZDR)' : ''} agora. Escolha outro modelo${zdr ? ' ou desligue a exigência de ZDR' : ''}.`
    : response.status === 429 ? 'O OpenRouter ou o provedor limitou o uso agora. Tente de novo em instantes.'
    : response.status === 400 ? `O ${name} recusou o formato do pedido${detail ? `: ${detail}` : '.'}`
    : 'Não foi possível concluir a resposta pelo OpenRouter.';
  return new ResponseError(message, response.status);
}

/** The request as OpenRouter takes it: the chosen model and level, the zero-retention requirement and the cache marker. */
function requestBody(choice: ModelChoice, zdr: boolean, request: Request) {
  return {
    model: choice.id, messages: request.messages, stream: true,
    ...(request.tools ? { tools: request.tools, parallel_tool_calls: true } : {}),
    ...(request.tool_choice ? { tool_choice: request.tool_choice } : {}),
    ...(choice.effort ? { reasoning: { effort: choice.effort } } : {}),
    ...(zdr ? { provider: { zdr: true } } : {}),
    // Anthropic models only cache when asked; the others cache on their own.
    ...(choice.id.startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } } : {}),
  };
}

function responder(choice: ModelChoice, key: string, zdr: boolean, signal: AbortSignal, onRetry: () => void): Respond {
  const send: Respond = async (request, onDelta) => {
    const response = await fetch(`${openRouterUrl}/chat/completions`, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(requestBody(choice, zdr, request)),
    });
    if (!response.ok) throw await responseError(response, choice.id, zdr);
    if (!response.body) throw new Error('O OpenRouter não retornou o fluxo da resposta.');
    return readChatStream(response.body, onDelta);
  };
  return async (request, onDelta) => {
    if (signal.aborted) throw new Error('Envio interrompido.');
    try {
      return await send(request, onDelta);
    } catch (error) {
      if (signal.aborted) throw error;
      // A refused key, no credit, a limit or an unsupported request fails the same way twice; a timeout may not.
      if (error instanceof ResponseError && error.status < 500 && error.status !== 408) throw error;
      onRetry();
      if (signal.aborted) throw error;
      return send(request, onDelta);
    }
  };
}

const encodeForRequest = (signal: AbortSignal) => {
  const encoded = new Map<string, ReturnType<typeof encodeAttachment>>();
  return (attachment: Parameters<typeof encodeAttachment>[0]) => {
    if (signal.aborted) throw new Error('Envio interrompido.');
    let part = encoded.get(attachment.key);
    if (!part) {
      part = encodeAttachment(attachment);
      encoded.set(attachment.key, part);
    }
    return part;
  };
};

/** The assistant's access to the agenda: reads run at once, writes only become proposals. */
const agendaTools: AgendaTools = {
  async read(tool, input) {
    if (!await readAssistantLookups()) throw new Error('O usuário desligou a consulta da agenda pelo Assistente. Trabalhe com o que ele informar.');
    const parsed = readTools[tool].schema.safeParse(input);
    if (!parsed.success) throw new Error(invalidInputMessage(parsed.error.issues));
    const now = DateTime.local();
    const { calendars, revision } = await loadOverview();
    if (tool === 'list_calendars') return describeCalendars(calendars, creationDefaults((await loadDisplaySettings())?.defaults));
    if (tool === 'free_time') {
      const data = parsed.data as FreeTimeInput;
      const { from, to } = searchRange(data, now);
      return freeTime(data, { events: await loadEntriesBetween(from, to, revision), calendars }, now);
    }
    const data = parsed.data as SearchInput;
    const kind = data.kind ?? 'all';
    const range = kind === 'alarm' ? undefined : searchRange(data, now);
    const [events, alarms] = await Promise.all([
      range ? loadEntriesBetween(range.from, range.to, revision) : [],
      kind === 'event' ? [] : loadStandaloneAlarms(),
    ]);
    return searchAgenda(data, { events, alarms, calendars }, now);
  },
  async batch(tool, input) {
    const [{ calendars }, display, records] = await Promise.all([loadOverview(), loadDisplaySettings(), loadAssistantRecords(batchTargets(tool, input))]);
    return prepareBatch(tool, input, { now: DateTime.local(), calendars, defaults: creationDefaults(display?.defaults), newId: randomUUID, records });
  },
};

export async function requestChat(scope: ChatScope, userMessageId: number, signal: AbortSignal,
  onProgress: (event: ChatProgress) => void, saveTrace: (message: Partial<AssistantMessage>) => Promise<void>) {
  const [key, settings] = await Promise.all([readApiKey(scope.profile), readSettings(scope.profile)]);
  if (!key) throw new Error('Cadastre a chave do OpenRouter nas configurações do Assistente.');
  const onRetry = () => onProgress({ stage: 'retry' });
  const respond = responder(settings.chat, key, settings.zdr, signal, onRetry);
  const summarize = responder(settings.compaction, key, settings.zdr, signal, onRetry);
  const meter: Meter = { model: settings.chat.id, effort: settings.chat.effort };
  const context = await chatContext(scope, userMessageId);
  if (!context.recent.length) throw new Error('Não consegui abrir o contexto desta conversa.');
  let summary = context.memory.summary;
  let recent = context.recent;
  if (contextTokens(summary, recent) > compactionTriggerTokens) {
    const { older, recent: kept } = splitForCompaction(recent);
    if (older.length) {
      try {
        const compacted = await compactConversation(summarize, summary, older, encodeForRequest(signal));
        summary = compacted.summary;
        meter.compaction = { model: settings.compaction.id, cost: compacted.usage?.cost ?? null };
        await saveChatMemory(scope, { summary, through: older[older.length - 1].id });
        recent = kept;
      } catch (error) {
        // Like the orchestrator: a summary that fails or comes back cut is dropped and the full history goes instead.
        if (signal.aborted || (error instanceof ResponseError && [401, 402, 429].includes(error.status))) throw error;
        summary = context.memory.summary;
      }
    }
  }
  if (signal.aborted) throw new Error('Envio interrompido.');
  return answerChat({ respond, encode: encodeForRequest(signal), summary, recent, eventId: randomUUID(), now: DateTime.local(), onProgress, meter,
    saveTrace: async update => { if (signal.aborted) throw new Error('Envio interrompido.'); await saveTrace(update); }, agenda: agendaTools });
}
