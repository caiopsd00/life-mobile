/**
 * The Life's database. Screens and services import only from here; the files next to this one are its parts:
 * `connection` opens the database and lines up the writes, `migrations` evolves its tables, and each other file keeps one subject.
 */
export { prepareDatabase } from './connection';
export { NewerDatabaseError } from './migrations';
export { withDatabaseSnapshot } from './snapshot';
export { type Overview, loadOverview, calendarUseCount, saveCalendar, saveCalendarOrder, savePreferredCalendar, deleteCalendar, importCalendars } from './calendars';
export {
  loadEntriesBetween, loadEntriesDescribed, loadTimelineCandidates, loadAlarmEntries, keepAlarmEntries, loadAlarmGroupNames, type EntryContext, loadEntryContext, findOccurrence, hasUnassignedEntries,
  loadGuestSuggestions, reviewEntryPages, loadStandaloneAlarms,
} from './entries';
export { readAgendaGridBlock, saveAgendaGridBlock } from './agendaBlocks';
export { loadDisplaySettings, changeDisplaySettings, saveDisplaySettings } from './displaySettings';
export { saveEntry, changeEntry, deleteEntry } from './entryWrites';
export { removeAlarmCard, restoreAlarmCard } from './alarmCards';
export { listGooglePushJobs, completeGooglePush, noteGooglePushProblem, refusedByGoogle } from './googleEntries';
export {
  planGoogleDeletion, planGoogleRangeDeletion, strandedGoogleExceptions, cancelStoredGoogleOccurrences, finishGoogleDeletion,
  type GoogleDeletion,
} from './googleDeletion';
export { seriesGoesFirst } from './seriesPoints';
export { planGoogleMove, finishGoogleMove, noteGoogleMove, listGoogleMoves, forgetGoogleMove, type GoogleMove } from './googleMove';
export { googleMeetTarget } from './googleAccess';
export { changeRecurringEvent } from './recurringWrites';
export { queueGoogleSeries } from './localSeries';
export {
  listGoogleAccounts, connectGoogleAccount, noteGoogleSync, disconnectGoogleAccount, listGoogleSources, setGooglePeoplePermission,
  readGoogleEventFamilies, readGoogleEvents, saveGoogleSource, retireGoogleSource, advanceGoogleSource, setGoogleWritePermission,
  setGoogleWriteDestination, type GoogleConnection, type GoogleSource,
} from './googleSources';
export {
  queueGoogleCreation, saveGoogleConference, listGoogleCreationLinks, listGoogleCreateJobs, startGoogleCreation, noteGoogleCreationProblem,
  completeGoogleCreation,
} from './googleCreations';
export { cancelGoogleCreation } from './googleUndo';
export {
  readChatPage, startChatTurn, updateChatReply, chatContext, chatCost, assistantCostRecord, saveChatMemory, attachmentsInUse, clearAssistantChat,
} from './assistantChat';
export { loadAssistantTargets, loadAssistantParent, resolveAssistantAction } from './assistantActions';
export { resolveAssistantBatch } from './assistantBatch';
export { loadAssistantRecords } from './assistantRows';
