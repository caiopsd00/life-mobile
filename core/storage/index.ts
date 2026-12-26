/**
 * The Life's database, as the screens and the rules import it; what the phone and the server tell each other goes straight to its files. The parts:
 * `connection` opens the database and lines up the writes, `migrations` evolves its tables, and each other file keeps one subject.
 */
export { onWritten, prepareDatabase } from './connection';
export { readMirrorBatch, readMirrorRows } from './mirrorChanges';
export { NewerDatabaseError } from './migrations';
export { type Overview, loadOverview, calendarUseCount, saveCalendar, saveCalendarOrder, savePreferredCalendar, deleteCalendar, importCalendars } from './calendars';
export {
  loadEntriesBetween, loadEntriesDescribed, loadTimelineCandidates, loadAlarmEntries, keepAlarmEntries, loadAlarmGroupNames, type EntryContext, loadEntryContext, loadSeries, findOccurrence, hasUnassignedEntries,
  loadGuestSuggestions, reviewEntryPages, loadStandaloneAlarms,
} from './entries';
export { readAgendaGridBlock, saveAgendaGridBlock } from './agendaBlocks';
export { loadDisplaySettings, changeDisplaySettings, saveDefaults, saveDisplaySettings } from './displaySettings';
export { answerAlarmOrders, loadAlarmOrders, orderAlarm } from './alarmOrders';
export { forgetHanded, readHanded } from './exchangePhone';
export { loadReviewProgress, saveReviewProgress } from './reviewProgress';
export { type DraftOutcome, draftOutcome, markDraftSaving, readEditorDraft, saveEditorDraft } from './editorDraft';
export { saveEntry, changeEntries, applyEdits, undoEntries, deleteEntry, type EntryEdit } from './entryWrites';
export { listGooglePushJobs, completeGooglePush, noteGooglePushProblem, refusedByGoogle } from './googleEntries';
export {
  planGoogleDeletion, planGoogleRangeDeletion, strandedGoogleExceptions, cancelStoredGoogleOccurrences, finishGoogleDeletion,
  type GoogleDeletion,
} from './googleDeletion';
export {
  listDecorationRemovals, settleDecorationRemoval, loadDecorationRemovals, forgetDecorationRemoval, restoreDecorationRemoval, type DecorationRemoval,
} from './decorationRemovals';
export { seriesGoesFirst } from './seriesPoints';
export { daysStartingOver, releaseLostOccurrences } from './googleSeries';
export { planGoogleMove, finishGoogleMove, noteGoogleMove, listGoogleMoves, forgetGoogleMove, type GoogleMove } from './googleMove';
export { googleMeetTarget } from './googleAccess';
export { accountUsedThere, agendasKeptHere, holdEarlierChanges, holdsEarlierChanges, letEarlierChangesGo, recordKeptHere, waitsForGoogle } from './keptHere';
export { changeRecurringEvent, trackRecurringChange } from './recurringWrites';
export { undoChanges, type RecordChange, type Undone } from './changeUndo';
export { queueGoogleCreation, queueGoogleSeries } from './localSeries';
export {
  listGoogleAccounts, connectGoogleAccount, noteGoogleSourceMissing, noteGoogleSync, disconnectGoogleAccount, listGoogleSources, setGooglePeoplePermission,
  readGoogleEventFamilies, readGoogleEvents, saveGoogleSource, retireGoogleSource, advanceGoogleSource, setGoogleWritePermission,
  setGoogleWriteDestination, type GoogleConnection, type GoogleSource,
} from './googleSources';
export {
  saveGoogleConference, listGoogleCreationLinks, listGoogleCreateJobs, startGoogleCreation, noteGoogleCreationProblem,
  completeGoogleCreation,
} from './googleCreations';
export { cancelGoogleCreation } from './googleUndo';
export {
  readChatPage, startChatTurn, restartChatTurn, updateChatReply, keepAnswering, chatContext, chatCost, assistantCostRecord, saveChatMemory, readChatDraft, saveChatDraft, attachmentsInUse, sentAttachments, clearAssistantChat,
} from './assistantChat';
export { type AssistantChoices, readAssistantChoices, saveAssistantChoices } from './assistantChoices';
export { loadAssistantTargets, loadAssistantParent, resolveAssistantAction, googleDeletionToConfirm, confirmGoogleDeletion } from './assistantActions';
export { undoApproval } from './assistantUndo';
export { resolveAssistantBatch } from './assistantBatch';
export { loadAssistantRecords } from './assistantRows';
