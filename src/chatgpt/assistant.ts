import { fetch } from 'expo/fetch';
import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { creationDefaults } from '../creationDefaults';
import { chatContext, loadAssistantRecords, loadDisplaySettings, loadEntriesBetween, loadOverview, loadStandaloneAlarms,
  saveChatMemory } from '../storage';
import { invalidInputMessage } from './actions';
import { describeCalendars, freeTime, searchAgenda, searchRange, type FreeTimeInput, type SearchInput } from './agenda-read';
import { batchTargets, prepareBatch } from './batch';
import { readTools } from './event-tool';
import { readAssistantLookups } from './readPreference';
import { encodeAttachment } from './attachments';
import { answerChat, compactConversation, contextTokens, splitForCompaction, type AgendaTools, type ChatProgress, type Respond } from './chat';
import { compactionTriggerTokens, type AssistantMessage, type ChatScope } from './history';
import { getAccess, resource } from './session';
import { readCompletedResponse } from './stream';

const models = {
  chat: { id: 'gpt-6.2-sol', effort: 'high', name: 'GPT-6.2 Sol' },
  compaction: { id: 'gpt-6-luna', effort: 'low', name: 'GPT-6 Luna' },
} as const;

class ResponseError extends Error {
  constructor(message: string, readonly parameter?: string, readonly status = 0) { super(message); }
}

async function responseError(response: Response, modelName: string) {
  const payload = await response.json().catch(() => undefined) as { error?: { code?: string; param?: string } } | undefined;
  const code = payload?.error?.code;
  const parameter = payload?.error?.param;
  const reference = response.headers.get('x-request-id');
  const details = [code?.match(/^[a-z0-9_]{1,100}$/i)?.[0], reference?.match(/^[a-z0-9_-]{1,100}$/i)?.[0]].filter(Boolean).join(' · ');
  const message = response.status === 429 ? 'O ChatGPT limitou o uso. Confira a franquia ou tente mais tarde.'
    : code === 'model_not_found' ? `O ${modelName} não está disponível para a conta conectada.`
    : code === 'subscription_sharing_user_not_eligible' ? 'Esta conta ou organização não permite o uso da franquia pelo Life.'
    : response.status === 401 || response.status === 403 ? 'A autorização não permite usar o ChatGPT. Confira a conexão da conta.'
    : code === 'subscription_sharing_unsupported_capability' || response.status === 415
      ? 'O ChatGPT recusou um formato ou recurso desta mensagem.'
      : 'Não foi possível concluir a resposta do ChatGPT.';
  return new ResponseError(details ? `${message} (${details})` : message, response.status === 400 ? parameter : undefined, response.status);
}

function responder(purpose: keyof typeof models, access: string, signal: AbortSignal, onRetry: () => void): Respond {
  const model = models[purpose];
  let summaries = true;
  let encrypted = true;
  const send: Respond = async (request, onDelta) => {
    const response = await fetch(`${resource}/responses`, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        ...request, model: model.id, store: false, stream: true,
        reasoning: { ...(summaries ? request.reasoning : undefined), effort: model.effort },
        include: encrypted ? request.include : undefined,
        ...(request.tools ? { parallel_tool_calls: true } : {}),
      }),
    });
    if (!response.ok) throw await responseError(response, model.name);
    if (!response.body) throw new Error('O ChatGPT não retornou o fluxo da resposta.');
    return readCompletedResponse(response.body, onDelta);
  };
  return async (request, onDelta) => {
    if (signal.aborted) throw new Error('Envio interrompido.');
    try {
      return await send(request, onDelta);
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ResponseError) {
        // Optional display metadata can be omitted without changing the model or reasoning effort.
        const optional = error.parameter === 'reasoning.summary' && summaries || /^include(?:\[0\])?$/.test(error.parameter ?? '') && encrypted;
        if (error.parameter === 'reasoning.summary') summaries = false;
        if (/^include(?:\[0\])?$/.test(error.parameter ?? '')) encrypted = false;
        // A limit, a refused authorization or an unsupported request fails the same way twice.
        if (!optional && error.status < 500) throw error;
      }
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
export const agendaTools: AgendaTools = {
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
  const access = await getAccess(scope.profile, signal, scope.account);
  const onRetry = () => onProgress({ stage: 'retry' });
  const respond = responder('chat', access, signal, onRetry);
  const summarize = responder('compaction', access, signal, onRetry);
  const context = await chatContext(scope, userMessageId);
  if (!context.recent.length) throw new Error('Não consegui abrir o contexto desta conversa.');
  let summary = context.memory.summary;
  let recent = context.recent;
  if (contextTokens(summary, recent) > compactionTriggerTokens) {
    const { older, recent: kept } = splitForCompaction(recent);
    if (older.length) {
      try {
        summary = await compactConversation(summarize, summary, older, encodeForRequest(signal));
        await saveChatMemory(scope, { summary, through: older[older.length - 1].id });
        recent = kept;
      } catch (error) {
        // Like the orchestrator: a summary that fails or comes back cut is dropped and the full history goes instead.
        if (signal.aborted || (error instanceof ResponseError && [401, 403, 429].includes(error.status))) throw error;
        summary = context.memory.summary;
      }
    }
  }
  if (signal.aborted) throw new Error('Envio interrompido.');
  return answerChat({ respond, encode: encodeForRequest(signal), summary, recent, eventId: randomUUID(), now: DateTime.local(), onProgress,
    saveTrace: async update => { if (signal.aborted) throw new Error('Envio interrompido.'); await saveTrace(update); }, agenda: agendaTools });
}
