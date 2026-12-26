import { fetch } from 'expo/fetch';
import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { creationDefaults } from '../settings/creationDefaults';
import { technicalText } from '../shared/text';
import {
  chatContext, loadAssistantRecords, loadDisplaySettings, loadEntriesBetween, loadOverview, loadStandaloneAlarms, saveChatMemory,
} from '../storage';
import { invalidInputMessage } from './actions';
import { describeCalendars, freeTime, searchAgenda, searchRange, type FreeTimeInput, type SearchInput } from './agendaRead';
import { heldRings } from '../alarms/alarms';
import { batchTargets, prepareBatch } from './batch';
import { readTools } from './eventTool';
import { readAssistantLookups } from './readPreference';
import { encodeAttachment } from '../../src/assistant/attachments';
import {
  answerChat, compactConversation, contextTokens, splitForCompaction, turnCost, type AgendaTools, type ChatProgress, type Meter, type Request, type Respond,
} from './chat';
import { compactionTriggerTokens, type AssistantMessage, type ChatScope, type Usage } from './history';
import { readApiKey } from './keys';
import { shortModel } from './models';
import { openRouterUrl } from './openrouter';
import { readSettings, type ModelChoice } from './settings';
import { AnswerError, InterruptedAnswer, readChatStream, savedMessage } from './stream';

class ResponseError extends AnswerError {
  readonly status: number;
  constructor(status: number, message: string, detail?: string) {
    super(message, detail);
    this.status = status;
  }
}

async function responseError(response: Response, model: string, zdr: boolean) {
  const payload = await response.json().catch(() => undefined) as { error?: { message?: unknown } } | undefined;
  const { status } = response;
  const name = shortModel(model);
  const message = status === 401 ? 'O OpenRouter recusou a chave. Confira a chave nas configurações do Assistente.'
    : status === 402 ? 'Acabaram os créditos do OpenRouter ou o limite desta chave. Adicione créditos ou aumente o limite da chave no site.'
    : status === 403 ? `O provedor do ${name} bloqueou este pedido. Escreva de outro jeito ou escolha outro modelo.`
    : status === 404 ? `Nenhum provedor atende o ${name}${zdr ? ' com retenção zero (ZDR)' : ''} agora. Escolha outro modelo${zdr ? ' ou desligue a exigência de ZDR' : ''}.`
    : status === 413 ? `Os anexos ficaram grandes demais para o ${name}. Envie menos fotos ou arquivos de cada vez.`
    : status === 429 ? 'O OpenRouter ou o provedor limitou o uso agora. Tente de novo em instantes.'
    : status === 400 ? `O ${name} não aceitou este pedido. Tente de novo ou escolha outro modelo.`
    : `O OpenRouter está com problemas agora. ${savedMessage} Tente de novo em instantes.`;
  return new ResponseError(status, message, typeof payload?.error?.message === 'string' ? payload.error.message : undefined);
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

/** Android's words for a connection that never opened: the request did not go out, so it cost nothing. */
const neverSent = (error: unknown) => /unable to resolve host|failed to connect|network is unreachable/i.test(String(error));

/** What happens to a request on the way: a second try, anything that arrives, and what an answer spent without finishing. */
type Watch = { retry: () => void; data: () => void; wasted: (usage?: Usage) => void };

function responder(choice: ModelChoice, key: string, zdr: boolean, signal: AbortSignal, watch: Watch): Respond {
  const send: Respond = async (request, onDelta) => {
    const response = await fetch(`${openRouterUrl}/chat/completions`, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(requestBody(choice, zdr, request)),
    }).catch((error: unknown) => {
      // Stopped or dropped before the first sign of life: the provider may have charged it.
      if (!neverSent(error)) watch.wasted();
      if (signal.aborted) throw error;
      throw new AnswerError(`Sem conexão. ${savedMessage}`, technicalText(error));
    });
    if (!response.ok) throw await responseError(response, choice.id, zdr);
    if (!response.body) throw new AnswerError(`O OpenRouter não respondeu. ${savedMessage}`);
    watch.data();
    try { return await readChatStream(response.body, onDelta, watch.data); }
    catch (error) {
      watch.wasted(error instanceof InterruptedAnswer ? error.usage : undefined);
      throw error;
    }
  };
  return async (request, onDelta) => {
    if (signal.aborted) throw new Error('Envio interrompido.');
    try {
      return await send(request, onDelta);
    } catch (error) {
      if (signal.aborted) throw error;
      // A refused key, no credit, a limit or an unsupported request fails the same way twice; a timeout may not.
      if (error instanceof ResponseError && error.status < 500 && error.status !== 408) throw error;
      // Neither does an answer that reached the size limit or a content filter: asking again would only pay twice.
      if (error instanceof InterruptedAnswer && !error.repeatable) throw error;
      watch.retry();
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
    return prepareBatch(tool, input, { now: DateTime.local(), calendars, defaults: creationDefaults(display?.defaults), newId: randomUUID, records, held: heldRings() });
  },
};

/** `onData` hears of everything that arrives, also while the older messages are being summed up. */
export async function requestChat(scope: ChatScope, userMessageId: number, signal: AbortSignal,
  onProgress: (event: ChatProgress) => void, saveTrace: (message: Partial<AssistantMessage>) => Promise<void>, onData: () => void = () => undefined) {
  const [key, settings] = await Promise.all([readApiKey(scope.profile), readSettings(scope.profile)]);
  if (!key) throw new Error('Cadastre a chave do OpenRouter nas configurações do Assistente.');
  const meter: Meter = { model: settings.chat.id, effort: settings.chat.effort, calls: [] };
  /** What was paid until here goes to the record at once: the app can close before the answer ends. */
  const saveCost = async () => {
    const cost = turnCost(meter);
    if (cost) await saveTrace({ cost });
  };
  const watch = { retry: () => { void saveCost().catch(() => undefined); onProgress({ stage: 'retry' }); }, data: onData };
  const respond = responder(settings.chat, key, settings.zdr, signal, { ...watch, wasted: usage => meter.calls.push(usage) });
  /** The summary's price adds up every try; one without a price leaves it unknown. */
  const paySummary = (usage: Usage | undefined, failed: boolean) => {
    const before = meter.compaction;
    const paid = (before?.cost ?? before?.known ?? 0) + (usage?.cost ?? 0);
    const priced = before?.cost !== null && usage?.cost != null;
    meter.compaction = { model: settings.compaction.id, ...(priced ? { cost: paid } : { cost: null, known: paid }), ...(failed ? { failed } : {}) };
  };
  const askSummary = responder(settings.compaction, key, settings.zdr, signal, { ...watch, wasted: usage => paySummary(usage, true) });
  const summarize: Respond = async request => {
    const step = await askSummary(request);
    paySummary(step.usage, !step.text);
    await saveCost();
    return step;
  };
  const context = await chatContext(scope, userMessageId);
  if (!context.recent.length) throw new Error('Não consegui abrir o contexto desta conversa.');
  try {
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
          if (signal.aborted || (error instanceof ResponseError && [401, 402, 429].includes(error.status))) throw error;
          summary = context.memory.summary;
        }
      }
    }
    if (signal.aborted) throw new Error('Envio interrompido.');
    return await answerChat({ respond, encode: encodeForRequest(signal), summary, recent, eventId: randomUUID(), now: DateTime.local(), onProgress, meter,
      saveTrace, agenda: agendaTools });
  } catch (error) {
    // Stopped, refused or broken on the way.
    await saveCost();
    throw error;
  }
}
