/**
 * The Life's records and their rules, without a database or a screen. `types` has the shape of each record and the other files
 * the rules of one subject. The larger subjects are imported from their own files: `recurringEvents` (changing part of a series),
 * `icalSchedule` and `calendarImport` (.ics) and `guests`.
 */
export {
  type Mode, type Kind, type Attendance, type EventStatus, type Frequency, type AlarmPause, type AlarmPauseWindow, type Calendar,
  type AlarmDefaults, type EventDefaults, type CreationDefaults, type SavedDefaults,
  type AlarmSettings, type EventAlarm, type RecurrencePoint, type RecurrenceDates, type GoogleResponse, type GuestPermissions, type GoogleEditChoices, type Entry,
  type Occurrence, type ReminderDetails, type AlertJob, type QuickAlarm,
} from './types';
export { eventStatuses, colors, colorNames, labels, frequencies, weekdayLabels } from './labels';
export { dayKey, today, isDay, isTime, shiftWallTime, recurrenceInstant } from './dates';
export { canCreateIn, creationCalendars, preferredCreationCalendar, type CalendarGroup, calendarGroup, calendarNotifies } from './calendars';
export {
  maxAlarmAdvance, maxSnooze, defaultAlarmTitle, defaultAlarmAdvance, defaultAlarmNotice, defaultRingMinutes, maxRampSeconds, rampChoices,
  maxRingMinutes, alarmPauseFor, skippedDays, skipsDay, skipAlsoDay, validateAlarmPause, selectAlarmPauseDay, alarmPauseWindow, isAlarmPaused, newEventAlarm,
  eventAlarms, alarmSource, alarmOfSource, quickSource, quickAlarmId, alarmTitle, validateAlarmSettings, alarmRamp,
} from './alarmSettings';
export {
  maxNotificationAdvance, defaultGuestPermissions, effectiveMode, hasAlarm, timelineTitleOptions, timelineTitle, notificationClock,
  entryAlerts, notifiesPhone, changeEntryAlert, attendanceFor, legacyEntry, atPhoneZone, eventStatus, onClock, occurrenceStatusKey, isFinished, appearsInTimeline,
  freshEntry, validateEntry,
} from './entries';
export { keepUntouched } from './joinEdits';
export {
  maxRepeatCount, monthlyWeekOptions, firstRepeat, sameDays, countedUntil, withCountedUntil, repeats, recurrencePointFor, drawnPoint, partDays, lastDay, occurrences, nextOccurrence,
} from './recurrence';
export {
  standaloneWeekdays, scheduleStandaloneAlarm, alarmToSave, alertZone, nextAlarmTime, keepsRing, reminderDetails, heldRing, ringKeptApart, nextAlarmFiring, alarmRingsAfter, passedAlarmJob, reminderCalendarLabel, noAgenda, planEntryAlerts,
} from './alertPlan';
