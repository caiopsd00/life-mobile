/**
 * What the page on the computer asks the server to do besides the reads of `viewFormat`, by the names the screens already use: the
 * first are of `core/storage`, the others of the Google engine. What the phone asks of the server at once is among them.
 */
export const storageActions = [
  'calendarUseCount', 'saveCalendar', 'saveCalendarOrder', 'savePreferredCalendar', 'deleteCalendar', 'importCalendars',
  'loadSeries', 'findOccurrence', 'loadAlarmGroupNames', 'loadGuestSuggestions', 'daysStartingOver', 'listGoogleAccounts', 'listGoogleSources',
  'saveEntry', 'applyEdits', 'undoEntries', 'deleteEntry', 'changeRecurringEvent', 'trackRecurringChange', 'undoChanges',
  'queueGoogleCreation', 'queueGoogleSeries', 'loadDecorationRemovals', 'forgetDecorationRemoval', 'restoreDecorationRemoval',
  'loadReviewProgress', 'saveReviewProgress', 'saveDefaults', 'orderAlarm', 'loadAlarmOrders',
] as const;
export const googleActions = [
  'sendQueuedGoogleCreation', 'syncGoogleCalendars', 'requireAgendaRead', 'undoSeriesChange', 'stopGoogleCreation', 'removeGoogleEvent', 'moveGoogleEventToAgenda',
  'createMeetForGoogleEvent', 'withSeriesInGoogle', 'holdSending', 'letGo', 'releaseSending',
] as const;
export type PageAction = typeof storageActions[number] | typeof googleActions[number];
/** `id`: asked again with the same one, as when the answer got lost, it is not done twice. The arguments and the result go as `wire` writes them. */
export type ActionRequest = { id: string; args: unknown };
