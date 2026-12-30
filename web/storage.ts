import { type ChatDraft, emptyDraft } from '../core/assistant/history';
import type { EditorDraft } from '../core/editor/editorDraft';
import { sameValue } from '../core/model/joinEdits';
import { storageActions } from '../core/protocol/pageActions';
import { defaultDisplaySettings, type DisplaySettings } from '../core/settings/displaySettings';
import type * as life from '../core/storage';
import { choose, readChoices, saveChoices, withChoices } from './choices';
import { ringingEntries } from './phone/told';
import { act, read, readEntries, readWithSeries } from './server';

/** Takes the place of `core/storage` in the page: the same reads and changes, asked to the server. */

type Asked = Pick<typeof life, typeof storageActions[number]>;
export const {
  calendarUseCount, saveCalendar, saveCalendarOrder, savePreferredCalendar, deleteCalendar, importCalendars,
  loadEntriesDescribed, loadSeries, findOccurrence, loadAlarmGroupNames, loadGuestSuggestions, daysStartingOver, listGoogleAccounts, listGoogleSources,
  saveEntry, applyEdits, undoEntries, deleteEntry, changeRecurringEvent, trackRecurringChange, undoChanges,
  queueGoogleCreation, queueGoogleSeries, loadDecorationRemovals, forgetDecorationRemoval, restoreDecorationRemoval,
  loadReviewProgress, saveReviewProgress, saveDefaults, orderAlarm, loadAlarmOrders,
  readChatPage, chatContext, chatCost, assistantCostRecord, loadAssistantRecords, loadAssistantParent, loadAssistantTargets, loadStandaloneAlarms, googleDeletionToConfirm,
  startChatTurn, restartChatTurn, keepAnswering, saveChatMemory, clearAssistantChat, resolveAssistantAction, resolveAssistantBatch, undoApproval,
  confirmGoogleDeletion, readAssistantChoices, saveAssistantChoices,
} = Object.fromEntries(storageActions.map(name => [name, (...args: unknown[]) => act(name, args)])) as unknown as Asked;

export const loadHome = () => read<{ overview: life.Overview; display?: DisplaySettings }>('overview');
export const loadOverview: typeof life.loadOverview = async () => (await loadHome()).overview;
export const loadEntriesBetween: typeof life.loadEntriesBetween = (earliest, latest, _revision, timeline = false) => readEntries('between', earliest, latest, timeline);
export const loadTimelineCandidates: typeof life.loadTimelineCandidates = latest => readEntries('timeline', latest);
/** The commitments of the rings Android holds, and of the ones just turned off, come with the alarms: the list still names them. */
export const loadAlarmEntries = () => readEntries('alarms', ringingEntries());
export const keepAlarmEntries: typeof life.keepAlarmEntries = () => undefined;
export const hasUnassignedEntries: typeof life.hasUnassignedEntries = alarmsOnly => read('unassigned', alarmsOnly);
export const loadEntryContext: typeof life.loadEntryContext = async id => {
  const items = await readEntries('context', id);
  const entry = items.find(item => item.id === id);
  return { entry, parent: items.find(item => item.id === entry?.icalParentId) };
};
export const reviewEntryPages: typeof life.reviewEntryPages = async function* (earliest) { yield await readWithSeries('review', earliest); };

/** The change is worked out here, over the records as they are there; if they change on the way, over them again. */
export const changeEntries: typeof life.changeEntries = async (ids, change, along) => {
  for (let tries = 0; tries < 5; tries++) {
    const edits = (await readEntries('records', [...new Set(ids)])).map((before): life.EntryEdit => ({ before, after: change(before) }));
    if (!edits.length || await applyEdits(edits, along)) return edits;
  }
  throw new Error('Isto está mudando em outro lugar agora. Tente de novo.');
};

/** How this browser shows the screens is only its own; what new commitments start with is of every device. */
export const loadDisplaySettings: typeof life.loadDisplaySettings = async () => {
  const { display } = await loadHome();
  return withChoices(display ?? defaultDisplaySettings, readChoices());
};
export const changeDisplaySettings: typeof life.changeDisplaySettings = async change => {
  const shown = await loadDisplaySettings() ?? defaultDisplaySettings;
  await saveDisplaySettings(change(shown), shown);
};
export const saveDisplaySettings: typeof life.saveDisplaySettings = async (next, shown = defaultDisplaySettings) => {
  saveChoices(choose(readChoices(), shown, next));
  if (next.defaults && !sameValue(next.defaults, shown.defaults)) await saveDefaults(next.defaults);
};
/** The grid is worked out each time: here nothing keeps it. */
export const readAgendaGridBlock: typeof life.readAgendaGridBlock = async () => undefined;
export const saveAgendaGridBlock: typeof life.saveAgendaGridBlock = async () => undefined;

/** The draft of an editor stays in this browser, with the change of the agenda its save or deletion began at. */
type KeptDraft = { draft: EditorDraft; saving?: number };
const draftKey = (profile: string) => `life.rascunho.v1.${profile}`;
function keptDraft(profile: string): KeptDraft | undefined {
  try { return JSON.parse(localStorage.getItem(draftKey(profile)) ?? 'null') as KeptDraft ?? undefined; } catch { return undefined; }
}
export const readEditorDraft: typeof life.readEditorDraft = async profile => {
  const found = keptDraft(profile);
  if (!found) return;
  const { draft, saving = null } = found;
  return { draft, ...await read<life.DraftOutcome>('draft', draft.value.id, draft.value.icalParentId ?? null, saving) };
};
export const saveEditorDraft: typeof life.saveEditorDraft = async (profile, draft) => {
  if (draft) localStorage.setItem(draftKey(profile), JSON.stringify({ draft } satisfies KeptDraft));
  else localStorage.removeItem(draftKey(profile));
};
export const markDraftSaving = async (profile: string) => {
  const { revision } = await loadOverview();
  const found = keptDraft(profile);
  if (found) localStorage.setItem(draftKey(profile), JSON.stringify({ ...found, saving: revision } satisfies KeptDraft));
};

/** Between the tries of saving an answer. */
const pauses = [2000, 8000, 20_000, 40_000];
/** What an answer brought was paid for, and saving it twice is the same as once: also with the server just started again, it is not lost. */
export const updateChatReply: typeof life.updateChatReply = async (...args) => {
  for (let tries = 0; ; tries++) {
    try { return await act('updateChatReply', args); } catch (error) {
      if (tries === pauses.length) throw error;
      await new Promise(resolve => { setTimeout(resolve, pauses[tries]); });
    }
  }
};

/** The message being written in the conversation stays in this browser too. */
const chatKey = ({ profile, account }: { profile: string; account: string }) => `life.conversa.v1.${account}.${profile}`;
export const readChatDraft: typeof life.readChatDraft = async scope => {
  try { return { ...emptyDraft, ...JSON.parse(localStorage.getItem(chatKey(scope)) ?? '{}') as Partial<ChatDraft> }; } catch { return emptyDraft; }
};
export const saveChatDraft: typeof life.saveChatDraft = async (scope, draft) => {
  if (draft.text || draft.attachments.length || Object.keys(draft.cards).length) localStorage.setItem(chatKey(scope), JSON.stringify(draft));
  else localStorage.removeItem(chatKey(scope));
};
