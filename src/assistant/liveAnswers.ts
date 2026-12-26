import { useSyncExternalStore } from 'react';
import type { AssistantMessage, ChatMessage, ChatScope } from '../../core/assistant/history';
import type { answerTurn } from '../../core/assistant/turn';

/**
 * The answers on their way, one for each profile. They belong to the app and not to the chat's screen: leaving it does not stop
 * them, and coming back finds them where they are.
 */
export type Reply = ChatMessage & AssistantMessage;
type Live = {
  /** The answer being written, with what is on screen of it and how to stop it. */
  running?: { reply: Reply; stage: string; stop: () => void };
  /** The ones that ended, by message: a page read before their end still has them as pending. */
  ended?: Record<number, Reply>;
  /** It ended with the chat closed, and the user did not see it yet. */
  unseen?: boolean;
};

const lives = new Map<string, Live>();
const watching = new Map<string, number>();
const listeners = new Set<() => void>();
const none: Live = {};
const change = (profile: string, update: Live) => {
  lives.set(profile, { ...lives.get(profile), ...update });
  listeners.forEach(listener => listener());
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const liveAnswer = (profile: string) => lives.get(profile) ?? none;
export const useLiveAnswer = (profile: string) => useSyncExternalStore(subscribe, () => liveAnswer(profile));
/** Whether an answer waits to be seen, for the mark on the Assistant's tab. */
export const useUnseenAnswer = (profile: string) => useSyncExternalStore(subscribe, () => !!liveAnswer(profile).unseen);

/** The chat is on screen, and what ends there is seen. Gives how it leaves. */
export function watchAnswers(profile: string) {
  watching.set(profile, (watching.get(profile) ?? 0) + 1);
  change(profile, { unseen: false });
  return () => { watching.set(profile, watching.get(profile)! - 1); };
}

/** Runs the answer of a turn to its end, whatever screen is open. */
export async function runAnswer(scope: ChatScope, turn: Parameters<typeof answerTurn>[1], answer: typeof answerTurn) {
  const { profile } = scope;
  const job = new AbortController();
  let running = { reply: turn.pending, stage: 'Preparando contexto…', stop: () => job.abort() };
  const show = (update: Partial<typeof running>) => change(profile, { running: running = { ...running, ...update } });
  show({});
  try { await answer(scope, turn, job, { reply: reply => show({ reply }), stage: stage => show({ stage }) }); }
  finally { change(profile, { running: undefined, ended: { ...liveAnswer(profile).ended, [running.reply.id]: running.reply }, unseen: !watching.get(profile) }); }
}

/** A message as it is now: the database learns of an answer only at each step. */
export function currentMessage(message: ChatMessage, { running, ended }: Live): ChatMessage {
  if (message.id === running?.reply.id) return running.reply;
  return message.role === 'assistant' && message.status === 'pending' ? ended?.[message.id] ?? message : message;
}
