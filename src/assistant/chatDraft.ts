import { useSyncExternalStore } from 'react';
import { attachmentsInUse, readChatDraft, saveChatDraft } from '../../core/storage';
import { removeLostAttachments } from './attachments';
import { type ChatDraft, type ChatScope, emptyDraft } from '../../core/assistant/history';

/**
 * What the user is writing in each conversation, with its attachments, and what they chose in the cards not decided yet. It stays
 * while they visit another screen, and in the database for when Android closes the app.
 */
const drafts = new Map<string, ChatDraft>();
const listeners = new Set<() => void>();
const keyOf = ({ profile, account }: ChatScope) => JSON.stringify([profile, account]);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const put = (key: string, draft: ChatDraft) => { drafts.set(key, draft); listeners.forEach(listener => listener()); };

/** Nothing until it is read. */
export const chatDraft = (scope: ChatScope) => drafts.get(keyOf(scope));
export const useChatDraft = (scope: ChatScope) => useSyncExternalStore(subscribe, () => chatDraft(scope));

/** Files no message nor draft uses are deleted only as the app opens the first conversation: later, one just picked could be taken for lost. */
let cleaned: Promise<void> | undefined;
export async function openDraft(scope: ChatScope) {
  cleaned ??= removeLostAttachments(attachmentsInUse).catch(() => undefined);
  const key = keyOf(scope);
  if (drafts.has(key)) return;
  const saved = await readChatDraft(scope);
  if (!drafts.has(key)) put(key, saved);
}

const saving = new Map<string, Promise<void>>();
/** Saves one at a time, always the newest: nothing waits for a timer, which Android stops when the app leaves the screen. */
async function save(scope: ChatScope, key: string) {
  let saved: ChatDraft | undefined;
  try {
    while (saved !== drafts.get(key)) {
      saved = drafts.get(key)!;
      await saveChatDraft(scope, saved);
    }
  } catch { /* It is still on screen, and the next change tries again. */ } finally { saving.delete(key); }
}

export function changeDraft(scope: ChatScope, change: (draft: ChatDraft) => ChatDraft) {
  const key = keyOf(scope);
  put(key, change(drafts.get(key) ?? emptyDraft));
  if (!saving.has(key)) saving.set(key, save(scope, key));
  return saving.get(key)!;
}
