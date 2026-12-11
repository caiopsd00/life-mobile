import { fetch } from 'expo/fetch';
import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { chatContext, readChatForCompaction, saveChatMemory } from '../storage';
import { encodeAttachment } from './attachments';
import { answerChat, compactConversation, type ChatProgress, type Request, type Respond } from './chat';
import type { AssistantMessage, ChatScope } from './history';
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
        ...(request.tools ? { parallel_tool_calls: false } : {}),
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

export async function requestChat(scope: ChatScope, userMessageId: number, signal: AbortSignal,
  onProgress: (event: ChatProgress) => void, saveTrace: (message: Partial<AssistantMessage>) => Promise<void>) {
  const access = await getAccess(scope.profile, signal, scope.account);
  const onRetry = () => onProgress({ stage: 'retry' });
  const respond = responder('chat', access, signal, onRetry);
  const summarize = responder('compaction', access, signal, onRetry);
  const { recent, memory } = await chatContext(scope, userMessageId);
  if (!recent.length) throw new Error('Não consegui abrir o contexto desta conversa.');
  let checkpoint = memory;
  while (true) {
    if (signal.aborted) throw new Error('Envio interrompido.');
    const older = await readChatForCompaction(scope, checkpoint.through, recent[0].id);
    if (!older.length) break;
    const summary = await compactConversation(summarize, checkpoint.summary, older, encodeForRequest(signal));
    if (signal.aborted) throw new Error('Envio interrompido.');
    checkpoint = { summary, through: older[older.length - 1].id };
    await saveChatMemory(scope, checkpoint);
  }
  return answerChat({ respond, encode: encodeForRequest(signal), summary: checkpoint.summary, recent, eventId: randomUUID(), now: DateTime.local(), onProgress,
    saveTrace: async update => { if (signal.aborted) throw new Error('Envio interrompido.'); await saveTrace(update); } });
}
