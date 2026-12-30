import type { DateTime } from 'luxon';
import type { GoogleEventDetails, GooglePush, GoogleReminders } from '../googleCalendar/types';
import type { ContactSuggestion } from './guests';
import type { eventStatuses } from './labels';

export type Mode = 'silent' | 'notification' | 'alarm';
export type Kind = 'event' | 'task' | 'away' | 'birthday' | 'alarm';
export type Attendance = 'inPerson' | 'online';
export type EventStatus = keyof typeof eventStatuses;
export type Frequency = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export type AlarmPause = { startDay?: string; endDay?: string };
export type AlarmPauseWindow = { startAt?: number; endBefore?: number };
export type Calendar = {
  id: string; name: string; color: string; mode: Mode; visible: boolean; googleSource?: string; googleWritable?: boolean;
  googleReadAccount?: string; googleWriteAccount?: string;
  googlePrimaryAccount?: string; googlePrimaryWritable?: boolean; googleMeetSupported?: boolean;
  /** The connected account can change this agenda in Google, even if the Life may only read it. */
  googleEditor?: boolean;
  /** Only on the computer: the phone is still the one that changes this agenda. */
  keptByPhone?: boolean;
  /** Position in the user's list of agendas. */
  order?: number;
  /** New commitments start in this agenda. */
  preferred?: boolean;
  /** Fora do escritório is recorded in this agenda. */
  outOfOffice?: boolean;
  /**
   * The user's choice on whether its commitments notify on the phone; see `calendarNotifies` for agendas without one. Their
   * own settings stay the same, and their alarms still ring.
   */
  notify?: boolean;
  /** Copied from an .ics file: it shows events but does not receive new ones. */
  imported?: boolean;
  /** What new commitments of this agenda start with, where it differs from the general defaults. */
  defaults?: SavedDefaults;
};
/** Settings a new alarm starts with; each alarm can still change them. */
export type AlarmDefaults = Pick<AlarmSettings, 'sound' | 'alarmTone' | 'vibrate' | 'snooze' | 'ringMinutes' | 'rampSeconds' | 'alarmNoticeOffset'>;
/** Settings a new commitment starts with. */
export type EventDefaults = {
  /** Minutes between start and end. */
  duration: number;
  /** Notification advances in minutes. */
  offsets: number[];
  /** How long before the commitment its alarm rings, in minutes. */
  alarmOffset: number;
  notify: boolean;
  /** New commitments also ring as an alarm. */
  wake: boolean;
  /** New commitments show in the Cronograma, which takes only those in person. */
  timeline: boolean;
};
export type CreationDefaults = { alarm: AlarmDefaults; event: EventDefaults };
/** Defaults as they are saved: what is absent comes from the level above. */
export type SavedDefaults = { alarm?: Partial<AlarmDefaults>; event?: Partial<EventDefaults> };
export type AlarmSettings = {
  alarmTime: string; alarmOffset?: number; alarmNoticeOffset?: number | null; alarmEnabled?: boolean;
  /** The days this alarm does not ring, dismissed one by one: ISO days separated by a space (see `skippedDays`). */
  alarmSkipDay?: string;
  alarmGroup?: string;
  alarmPause?: AlarmPause | null; alarmTone?: { uri: string; title: string } | null;
  sound: 'default' | 'gentle' | 'silent' | 'custom'; vibrate: boolean; snooze: number; ringMinutes?: number;
  /** 0 or absent rings at full volume at once; the legacy 'gentle' sound ramps for a minute. */
  rampSeconds?: number;
};
export type EventAlarm = AlarmSettings & { id: string; text?: string };
export type RecurrencePoint = number | string;
export type RecurrenceDates = {
  startDay: string; endDay: string; startTime: string; endTime: string; allDay: boolean; zone: string;
  /** Absent in a series moved before this was kept (see `legacyEntry`). */
  weekdays?: number[];
};
export type GoogleResponse = 'accepted' | 'declined' | 'tentative';
export type GuestPermissions = { modify: boolean; invite: boolean; seeList: boolean };
/** What the editor tells about a Google event besides the record itself. Read when saving, never stored. */
export type GoogleEditChoices = {
  /** The Google color picked; null is the agenda's color. */
  googleColorChoice?: string | null;
  /** The guests chosen, and whether Google e-mails them about the change. */
  googleGuests?: string; googleNotify?: boolean;
  /** The user's answer to an invitation, with an optional note for the organizer; none yet when an answer is taken back. */
  googleResponse?: { status: GoogleResponse | 'needsAction'; comment?: string; email?: string };
  /** The edit that made the event repeat is taken back: it is a single event again. */
  googleSingle?: boolean;
  /** The description Google had before the edit taken back, with its formatting. */
  googleDescription?: string;
  /** The notifications Google had before the edit taken back, while the Life had others only of its own. */
  googleReminders?: GoogleReminders;
};
export type Entry = AlarmSettings & GoogleEditChoices & {
  id: string; calendarId: string | null; title: string; kind: Kind;
  startDay: string; endDay: string; startTime: string; endTime: string; zone: string; allDay: boolean;
  frequency: Frequency; interval: number; weekdays: number[]; until: string;
  /** Ends after this many occurrences; `until` holds the date of the last one. */
  count?: number;
  /** A monthly repetition on the nth weekday of the start date (1–4, or -1 for the last), as "every 2nd Tuesday". */
  monthlyWeek?: number;
  mode: Mode | 'inherit'; offsets: number[]; enabled: boolean;
  status?: EventStatus; occurrenceStatuses?: Record<string, EventStatus>;
  attendance?: Attendance; includeInTimeline?: boolean; timelineTitle?: string; awayDeclineNew?: boolean;
  notifyWithAlarm?: boolean; notificationTime?: string; alarms?: EventAlarm[];
  /** A clock alarm's dismissed days, as `alarmSkipDay`. */
  skipDay: string;
  guests: string; guestContacts?: ContactSuggestion[]; meeting: string; location: string; description: string; attachment: string;
  color: string; visibility: 'default' | 'private' | 'public'; busy: boolean;
  completed: string[];
  icalSchedule?: string; icalSeries?: boolean; icalParentId?: string; googleSource?: string;
  recurrenceRange?: { from?: RecurrencePoint; before?: RecurrencePoint; excluded?: RecurrencePoint[] };
  recurrenceShift?: { dates: RecurrenceDates; until: string; start: number; end: number };
  recurrenceId?: RecurrencePoint;
  googleDetails?: GoogleEventDetails; googleAlertOverride?: boolean; googlePush?: GooglePush;
  /** Google's e-mail reminders, in minutes before the start. Kept for a new event; read when saving a synced one. */
  emailReminders?: number[];
  /** Guests marked optional, and what guests may do, as in Google Agenda. Kept for a new event; read when saving a synced one. */
  optionalGuests?: string[]; guestPermissions?: GuestPermissions;
  googleEventId?: string; googleMeetStatus?: 'pending' | 'failure';
  /** A new event on its way to Google; `blocked` when Google refused it, `continues` when it is the new part of a split series, which only ends in Google once this one is there. */
  googlePending?: { attempted: boolean; problem: string | null; blocked?: boolean; continues?: boolean }; googleCreated?: boolean;
  googleLocalDetails?: { guests: string; meeting: string; attachment: string };
};
export type Occurrence = { entry: Entry; day: string; start: DateTime; end: DateTime; key: string; recurrencePoint?: RecurrencePoint };
export type ReminderDetails = {
  calendar?: string;
  start: number;
  end: number;
  allDay?: { first: string; last: string };
};
export type AlertJob = { id: string; source: string; at: number; title: string; mode: 'alarm' | 'notification'; vibrate: boolean; snooze: number; sound: Entry['sound'];
  toneUri?: string;
  /** Minutes before the ring from which the alarm is in the notifications; none when the user turned its notice off. */
  noticeLead?: number;
  alarmAt?: number; ringMinutes?: number; rampSeconds?: number; reminder?: ReminderDetails;
  /** The zone that gave a clock alarm this time: the ring keeps it in a snooze taken on a trip. */
  zone?: string;
  /** Only of an event's alarm: its agenda, or `noAgenda`. "Não perturbe" may be for some of them. */
  agenda?: string;
  /** The app's default snooze, for alarms snoozed together with different snoozes. */
  groupSnooze?: number;
  /** The user's default alarm, for the buttons of an event notification that create one 1 hour or 30 minutes before. */
  quickAlarm?: QuickAlarm };
export type QuickAlarm = Pick<AlertJob, 'sound' | 'toneUri' | 'vibrate' | 'snooze' | 'ringMinutes' | 'rampSeconds' | 'groupSnooze'>;
