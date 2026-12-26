import { keepAnswering, updateChatReply } from '../storage';
import { errorMessage } from '../shared/text';
import { requestChat } from './request';
import { type AssistantMessage, type ChatMessage, type ChatScope, joinCosts, photoCount } from './history';
import { AnswerError } from './stream';

/** A connection with no sign of life for this long is dropped; a long answer that keeps streaming is never cut. */
const silentLimit = 180_000;
/** Each photo adds a few seconds before the first sign of life, while they upload. */
const photoUpload = 6_000;
/** While it is being written, the other device hears of it this often. */
const heardEvery = 60_000;

type Reply = ChatMessage & AssistantMessage;

/**
 * Answers a message already saved with its pending reply, showing the text as it arrives. The reply is saved at each
 * step and at the end, complete or with what interrupted it.
 */
export async function answerTurn(scope: ChatScope, { sent, pending }: { sent: ChatMessage; pending: Reply }, job: AbortController,
  show: { reply: (message: Reply) => void; stage: (label: string) => void }) {
  let reply = pending;
  // What arrived since the last saved step.
  let reasoning = '';
  let text = '';
  let frame: number | undefined;
  const clearFrame = () => { if (frame !== undefined) cancelAnimationFrame(frame); frame = undefined; };
  let silence: ReturnType<typeof setTimeout> | undefined;
  let gaveUp = false;
  const listen = (ms = silentLimit) => { clearTimeout(silence); silence = setTimeout(() => { gaveUp = !job.signal.aborted; job.abort(); }, ms); };
  let heard = Date.now();
  const alive = () => {
    listen();
    if (Date.now() - heard < heardEvery) return;
    heard = Date.now();
    void keepAnswering(scope, reply.id).catch(() => undefined);
  };
  /** Back to the last saved step: what had arrived after it will come again. */
  const drop = (stage: string) => { clearFrame(); text = ''; show.reply(reply); show.stage(stage); };
  /** Asked again, the answer keeps what the tries before it cost. */
  const add = (update: Partial<AssistantMessage>) => { reply = { ...reply, ...update, ...(update.cost ? { cost: joinCosts(pending.cost, update.cost) } : {}) }; };
  const save = async (update: Partial<AssistantMessage>) => {
    add(update);
    await updateChatReply(scope, reply);
  };
  const checkStopped = () => { if (job.signal.aborted) throw new Error('Envio interrompido.'); };
  listen(silentLimit + photoCount(sent) * photoUpload);
  try {
    checkStopped();
    const result = await requestChat(scope, sent.id, job.signal, progress => {
      if (job.signal.aborted) return;
      if (progress.stage === 'retry') { reasoning = ''; drop('Tentando novamente…'); return; }
      if (progress.stage === 'step') { drop('Analisando os resultados…'); return; }
      show.stage(progress.stage === 'tool' ? progress.label ?? 'Preparando a proposta…' : progress.stage === 'reasoning' ? 'Pensando…' : 'Respondendo…');
      if (progress.update) {
        add(progress.update);
        reasoning = '';
        show.reply(reply);
      }
      if (!progress.text) return;
      if (progress.stage === 'reasoning') reasoning += progress.text;
      if (progress.stage === 'answer') text += progress.text;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        show.reply({ ...reply, text, reasoning: [reply.reasoning, reasoning].filter(Boolean).join('\n\n') });
      });
    }, save, alive);
    clearFrame();
    // An answer that got to the end stays, even if the user stopped it at the last moment: it was paid in full.
    await save(result);
  } catch (error) {
    clearFrame();
    await save({ status: 'error', error: gaveUp ? 'O modelo ficou 3 minutos sem mandar nada e a resposta foi encerrada. Tente de novo.'
      : job.signal.aborted ? 'Resposta interrompida. Você pode continuar a conversa.'
      : errorMessage(error, 'Não foi possível concluir esta ação.'),
    ...(!job.signal.aborted && error instanceof AnswerError && error.detail ? { errorDetail: error.detail } : {}) });
  } finally {
    clearTimeout(silence);
  }
  show.reply(reply);
}
