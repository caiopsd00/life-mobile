import type { Handed } from './exchangeFormat';

/**
 * What the page on the computer asks the server to do besides the reads of `viewFormat`, by the names the screens already use: the
 * first are of `core/storage`, the others of the Google engine. What the phone asks of the server at once is among them.
 */
export const storageActions = [
  'calendarUseCount', 'saveCalendar', 'saveCalendarOrder', 'savePreferredCalendar', 'deleteCalendar', 'importCalendars',
  'loadEntriesDescribed', 'loadSeries', 'findOccurrence', 'loadAlarmGroupNames', 'loadGuestSuggestions', 'daysStartingOver', 'listGoogleAccounts', 'listGoogleSources',
  'saveEntry', 'applyEdits', 'undoEntries', 'deleteEntry', 'changeRecurringEvent', 'trackRecurringChange', 'undoChanges',
  'queueGoogleCreation', 'queueGoogleSeries', 'loadDecorationRemovals', 'forgetDecorationRemoval', 'restoreDecorationRemoval',
  'loadReviewProgress', 'saveReviewProgress', 'saveDefaults', 'orderAlarm', 'loadAlarmOrders',
  'readChatPage', 'chatContext', 'chatCost', 'assistantCostRecord', 'loadAssistantRecords', 'loadAssistantParent', 'loadAssistantTargets', 'loadStandaloneAlarms', 'googleDeletionToConfirm',
  'startChatTurn', 'restartChatTurn', 'updateChatReply', 'keepAnswering', 'saveChatMemory', 'clearAssistantChat', 'resolveAssistantAction', 'resolveAssistantBatch', 'undoApproval',
  'confirmGoogleDeletion', 'readAssistantChoices', 'saveAssistantChoices',
] as const;
export const googleActions = [
  'sendQueuedGoogleCreation', 'syncGoogleCalendars', 'requireAgendaRead', 'undoSeriesChange', 'stopGoogleCreation', 'removeGoogleEvent', 'moveGoogleEventToAgenda',
  'createMeetForGoogleEvent', 'withSeriesInGoogle', 'holdSending', 'letGo', 'releaseSending',
] as const;
export type PageAction = typeof storageActions[number] | typeof googleActions[number];
/**
 * `id`: asked again with the same one, as when the answer got lost, it is not done twice. The arguments and the result go as `wire` writes
 * them. `opening`: on asking again, the opening of the server it was first asked of (`ViewState`); another one cannot tell whether it was done.
 */
export type ActionRequest = { id: string; args: unknown; opening?: string };
/** For how long after the first time the same thing can be asked again. The server remembers it for longer: asked later still, it would be done over what came after it. */
export const askAgainFor = 5 * 60_000;
/** `handed`: what this took from one record to another, for who asked to follow the alarms. */
export type ActionAnswer = { result: unknown; handed?: Handed[] };
