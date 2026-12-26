import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, ScrollView, TextInput, View } from 'react-native';
import { device } from '../../core/device';
import type { RemovedDecoration } from '../../core/airDomo/panelApi';
import { decorationCode } from '../../core/airDomo/reservations';
import { AlarmControls } from '../alarms/AlarmSettings';
import { WeekdayCircles } from '../alarms/AlarmFields';
import { CalendarPicker } from '../calendars/CalendarFields';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { MoveButton } from '../alarms/MoveAlarm';
import { RingAgainButton } from '../alarms/RingAgain';
import { nextRingLabel, offLabel, repeatLabel } from '../../core/alarms/alarmLabels';
import { alarmGroupName } from '../../core/alarms/alarmGroups';
import { onItsRing, ringIfOn, saveAlarmEdits, setAlarmActive, withoutEventAlarm } from '../../core/alarms/alarmEdits';
import { heldRings, pendingSnooze } from '../../core/alarms/alarms';
import { type ProposalEdit, reviewedProposal, withoutLimits } from '../../core/assistant/actions';
import { isWorkspaceAccount, preferredOutOfOfficeCalendar } from '../../core/googleCalendar/create';
import { applyGoogleReminders } from '../../core/googleCalendar/projection';
import { editingRights, outOfOfficeBlock } from '../../core/googleCalendar/rights';
import {
  editedGoogleEntry, editReachesGoogle, googleColorId, googleEventColors, googleGuestEmails, googleGuestPermissions,
  googleReminderLimit, mergedGoogleEdit, selfAttendee,
} from '../../core/googleCalendar/update';
import { type ContactSuggestion, guestEmails, isGuestEmail, rememberGuests } from '../../core/model/guests';
import { settleEdit } from '../../core/model/edits';
import { editImportedTiming, type RepeatValues } from '../../core/model/icalSchedule';
import {
  alarmPauseWindow, alarmTitle, type Attendance, attendanceFor, type Calendar, calendarNotifies, canCreateIn, type CreationDefaults, changeEntryAlert, dayKey, defaultAlarmTitle, defaultGuestPermissions,
  type Entry, entryAlerts, type EventAlarm, eventAlarms, type EventStatus, eventStatus, eventStatuses, type GoogleResponse,
  type GuestPermissions, labels, lastDay, newEventAlarm, isAlarmPaused, nextAlarmFiring, occurrenceStatusKey, repeats, alarmToSave, standaloneWeekdays,
  type RecurrencePoint, timelineTitleOptions, validateEntry, withCountedUntil,
} from '../../core/model';
import { occurrenceDraft, type RecurringAction, recurringOccurrence, recurringRange, type RecurringScope } from '../../core/model/recurringEvents';
import type { ReviewField } from '../review/review';
import { daysStartingOver, loadGuestSuggestions } from '../../core/storage';
import { builtInDefaults, calendarDefaults, eventAlarmDefaults, switchDefaults } from '../../core/settings/creationDefaults';
import { saveError } from '../../core/shared/text';
import {
  Button, Card, Chip, ChoiceField, ConfirmDialog, DateField, Field, FormActions, Icon, s, Section, TimeField, Toggle, Txt, useTheme,
} from '../ui';
import { useLocalQuery } from '../shared/useLocalQuery';
import { AdvanceList } from './AdvanceList';
import { afterMove, type AllDayMemory, canDuplicate, changedByUser, changeRule, changeStart, leavesLife, momentText, onChosenDay, openedDraft, type PutOff, putOffText, startingOn, startingScope, statusOrAlarms, switchAllDay } from '../../core/editor/decisions';
import { copyToSave } from '../../core/editor/duplicateEntry';
import { DescriptionLinks } from './DescriptionLinks';
import { otherZoneText } from './eventZone';
import { AlarmRemovalDialog, DecorationRemovalDialog, InviteDialog, NotifyGuestsDialog, RecurringScopeDialog, StartOverDialog } from './EditorDialogs';
import { EventAlarmCards } from './EventAlarmCards';
import { EventColorField, RepeatField } from './EventPickers';
import { repeatSummary, seriesLimit, seriesRepeat } from '../../core/editor/repeatSummary';
import { GoogleGuestPicker, SyncedGoogleDetails } from './GoogleGuests';
import { useUnsavedChanges } from './editorBack';
import type { EntryChanges } from '../../core/editor/editorDraft';
import type { MovedEvent } from '../../core/records/recordActions';

const noGuests: ContactSuggestion[] = [];
const kinds = ['event', 'away'] as const;
const modalities: { id: Attendance; label: string }[] = [{ id: 'inPerson', label: 'Presencial' }, { id: 'online', label: 'Online' }];
const visibilities = [{ id: 'default', label: 'Padrão' }, { id: 'private', label: 'Privado' }, { id: 'public', label: 'Público' }] as const;
const responses = [{ id: 'accepted', label: 'Sim' }, { id: 'declined', label: 'Não' }, { id: 'tentative', label: 'Talvez' }] as const;
const statusOptions = (Object.keys(eventStatuses) as EventStatus[]).map(id => ({ id, label: eventStatuses[id] }));
const deletedText = 'Este compromisso foi excluído enquanto estava aberto aqui. Volte e confira.';
const goneText = 'Este evento mudou de dia ou saiu da série enquanto estava aberto aqui. Volte à agenda e abra de novo.';

type EntryEditorActions = {
  /** `inPlace`: what changed, when it is only the status or the alarms and no new record comes of it. `movedFrom`: the Google agenda the series has just left. */
  changeRecurring: (action: RecurringAction, inPlace?: Partial<Entry>, movedFrom?: string) => Promise<void>;
  save: (entry: Entry) => Promise<void>; createMeet: (id: string) => Promise<void>;
  /** Sends to Google what is only in the Life; `series` when it is a change to a whole series. */
  publish: (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean, series?: RecurringAction) => Promise<void>;
  cancelPublish: (id: string) => Promise<void>; remove: (id: string, notify?: boolean, decoration?: RemovedDecoration) => Promise<void>;
  /** Moves a Google event, or a whole series, to another agenda of the same account. */
  moveCalendar: (id: string, calendarId: string, notify?: boolean, point?: RecurrencePoint) => Promise<MovedEvent>;
};
type DraftReview = { apply: (edit: ProposalEdit) => void; series?: Entry; occurrenceOnly?: boolean; keepImportedRepeat?: boolean };

export function EntryEditor({ original, parent, occurrence, occurrenceStatus, calendars, revision, existing, timelineDefault, initialAlarmId, defaults = builtInDefaults, rings, duplicate, save, publish, createMeet, cancelPublish, remove, moveCalendar, changeRecurring, close: closeEditor, review, resumed, keep, proposal }: {
  original: Entry; parent?: Entry; occurrence?: string; occurrenceStatus?: string; calendars: Calendar[]; revision: number; existing: boolean; timelineDefault?: boolean; initialAlarmId?: string;
  /** The general defaults: an agenda's own go over them. */
  defaults?: CreationDefaults;
  /** Moves the next ring of the saved alarm or rings it once more today; without them the buttons do not show. */
  rings?: Pick<AlarmActions, 'move' | 'ringAgain'>;
  /** Prepares a new, unsaved copy of what the editor shows, or of what was just saved, and gives how to open it; without it the button does not show. */
  duplicate?: (shown: Entry, saved?: { change?: RecurringAction }) => Promise<() => void>;
  close: () => void;
  /** One step of a review: only the chosen fields show; `alarmId` narrows it to one alarm of the commitment. */
  review?: { fields: ReadonlySet<ReviewField>; alarmId?: string; skip: () => void };
  /** What was left unsaved when Android closed the app, to go on from it; `keep` is told what there is to go on from. */
  resumed?: EntryChanges; keep?: (changes?: EntryChanges) => void;
} & (EntryEditorActions & { proposal?: never } | Partial<Record<keyof EntryEditorActions, never>> & { proposal: DraftReview })) {
  const t = useTheme();
  const managed = !!(original.googleSource || original.googlePending);
  const series = proposal?.series ?? parent ?? original;
  // A series read from Google keeps its rule in the RRULE; the Life says it in words when it can.
  const seriesRule = seriesRepeat(series);
  const seriesRepeatText = seriesRule ? repeatSummary(seriesRule, series.startDay) : series.icalSeries ? 'Série recorrente da agenda'
    : repeatSummary({ ...series, until: lastDay(series) }, series.startDay);
  // A commitment kept only in the Life inside a Google agenda (saved before sending was possible) goes to Google whole.
  const strandedInGoogle = !proposal && existing && leavesLife(original, calendars.find(c => c.id === original.calendarId));
  // A Google series asks the same question Google Agenda asks: this event, this and following, or all events.
  const scoped = !proposal && existing && (!managed || !!series.googleSource && !!calendars.find(c => c.id === series.calendarId)?.googleWritable && !original.googlePending) && !strandedInGoogle
    && !series.googlePending && series.kind !== 'alarm' && repeats(series);
  // One left only in the Life goes to Google whole when saved, but deleting asks about its days as in any other series.
  const strandedSeries = strandedInGoogle && repeats(series);
  // The occurrence of that day also when the series now happens at another time.
  const reached = useMemo(() => (scoped || strandedSeries) && !parent ? recurringOccurrence(original, occurrence, occurrenceStatus) ?? recurringOccurrence(original, occurrence) : undefined,
    [scoped, strandedSeries, parent, original, occurrence, occurrenceStatus]);
  const selected = scoped ? reached : undefined;
  const statusKey = selected ? occurrenceStatusKey(selected) : occurrenceStatus;
  const opened = useMemo(() => openedDraft(original, selected, parent), [original, selected, parent]);
  const [initial, setInitial] = useState(resumed?.initial ?? opened);
  const [edited, set] = useState(resumed?.edited ?? opened);
  const [placed, setPlaced] = useState(resumed?.placed || !!selected);
  // The series no longer happens on the day that was opened: the draft stays as it is, and only opening it again can tell what it changes.
  const gone = placed && !parent && !selected;
  // Deleted elsewhere, as by a sync: saving would create it again.
  const existed = useRef(existing);
  if (existing) existed.current = true;
  const deleted = existed.current && !existing;
  // What changes in the record while it is open (a sync, or the occurrence, which can arrive after the first render) shows in
  // every field the user has not touched, so saving does not take it back.
  if (opened !== initial && !gone) {
    if (selected && !placed) setPlaced(true);
    setInitial(opened);
    set(mergedGoogleEdit(opened, initial, edited));
  }
  const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [expandedAlarm, setExpandedAlarm] = useState<string | null>(() => initialAlarmId ?? eventAlarms(original)[0].id);
  const [addMeet, setAddMeet] = useState(resumed?.addMeet ?? false);
  const [guestQuery, setGuestQuery] = useState(resumed?.guestQuery ?? '');
  const [prompt, setPrompt] = useState<'interrupt' | 'delete' | 'decoration' | 'undo'>();
  const [removingAlarm, setRemovingAlarm] = useState(false);
  // In a review, the alarm's own switch: turned off there, it stays off whatever else changes.
  const [switchedOff, setSwitchedOff] = useState(resumed?.switchedOff ?? false);
  // Google Agenda's question before a change reaches the guests: send them an e-mail or not.
  const [notifyPrompt, setNotifyPrompt] = useState<{ action: 'save' | 'delete'; run: (notify: boolean) => void; occurrences?: number }>();
  const [notificationsTouched, setNotificationsTouched] = useState(resumed?.notificationsTouched ?? false);
  const [inviteConfirmation, setInviteConfirmation] = useState<{ entry: Entry; sender: string; calendar: string; emails: string[] }>();
  const [keepImportedRepeat, setKeepImportedRepeat] = useState(resumed?.keepImportedRepeat ?? proposal?.keepImportedRepeat ?? !!series.icalSeries);
  const [confirmation, setConfirmation] = useState<{ action: 'save' | 'delete'; scope: RecurringScope; entry?: Entry; untilDay?: string }>();
  const [startOver, setStartOver] = useState<{ days: number; run: () => void }>();
  const [putOff, setPutOff] = useState<PutOff | undefined>(resumed?.putOff);
  const changed = () => changedByUser(edited, initial) || !!guestQuery.trim();
  const keeper = useRef(keep);
  keeper.current = keep;
  useEffect(() => {
    keeper.current?.(changed() && !deleted ? { initial, edited, placed, guestQuery, keepImportedRepeat, addMeet, notificationsTouched, switchedOff, putOff } : undefined);
  }, [initial, edited, placed, guestQuery, keepImportedRepeat, addMeet, notificationsTouched, switchedOff, putOff, deleted]);
  // Closed for whatever reason (saved, discarded, deleted), there is nothing to go on from.
  useEffect(() => () => keeper.current?.(), []);
  const { leave: close, leaveFor, dialog: discardDialog } = useUnsavedChanges({ saving: busy, close: closeEditor, changed,
    what: original.kind === 'alarm' ? 'despertador' : 'compromisso' });
  // "Duplicar" saves what changed first, by the same way as "Salvar", with every question it asks on the way.
  const copying = useRef(false);
  const openCopy = async (shown: Entry, saved?: { change?: RecurringAction }) => {
    setBusy(true); setError(undefined);
    try { leaveFor(await duplicate?.(shown, saved)); }
    catch { setError(`${saved ? 'As mudanças foram salvas, mas não' : 'Não'} foi possível abrir a cópia. Tente de novo.`); }
    finally { setBusy(false); }
  };
  const afterSaving = async (entry?: Entry, change?: RecurringAction) => {
    if (copying.current && entry) await openCopy(entry, { change });
    else close();
  };
  const press = (action: 'save' | 'copy') => {
    copying.current = action === 'copy';
    if (copying.current && !changed() && sameRule && !(canPublishMeet && addMeet)) void openCopy(draft);
    else void submit(draft, canPublish);
  };
  const newOutOfOffice = !proposal && !existing && edited.kind === 'away';
  const outOfOfficeCalendar = edited.kind === 'away' ? preferredOutOfOfficeCalendar(calendars) : undefined;
  const homeCalendar = calendars.find(c => c.id === original.calendarId);
  const rights = useMemo(() => editingRights(original, homeCalendar), [original, homeCalendar]);
  const { writable: googleWrite, organizes: isOrganizer, block: editBlock, locked: fieldsLocked } = rights;
  const canMove = rights.movable && !proposal;
  const managedDraft = { ...editedGoogleEntry(original, edited, initial, fieldsLocked),
    googleColorChoice: edited.googleColorChoice, googleGuests: edited.googleGuests, guestContacts: edited.guestContacts,
    googleResponse: edited.googleResponse, emailReminders: edited.emailReminders, optionalGuests: edited.optionalGuests,
    guestPermissions: edited.guestPermissions, calendarId: canMove ? edited.calendarId : original.calendarId };
  // Until the user changes them, a Google event shows Google's reminders.
  const draft = managed ? managedDraft.googleDetails && !managedDraft.googleAlertOverride && !notificationsTouched
    ? applyGoogleReminders(managedDraft, managedDraft.googleDetails) : managedDraft :
    newOutOfOffice && edited.calendarId === null ? { ...edited, calendarId: outOfOfficeCalendar?.id ?? null } : edited;
  const isAlarm = draft.kind === 'alarm'; const calendar = calendars.find(c => c.id === draft.calendarId);
  const shows = (...fields: ReviewField[]) => !review || fields.some(field => review.fields.has(field));
  // A review of alarms edits one alarm of the commitment and nothing else in it.
  const oneAlarm = !!review?.alarmId && !isAlarm;
  const isEvent = !isAlarm && !oneAlarm;
  const alarmFields = review && !review.fields.has('alarm') ? review.fields : undefined;
  // Holidays, read-only Google agendas and imported copies do not receive commitments; an existing one keeps its own agenda.
  const pickerCalendars = managed ? calendars.filter(c => c.id === original.calendarId
    || canMove && !!c.googleSource && !!c.googleWritable && c.googleWriteAccount === homeCalendar?.googleWriteAccount)
    : calendars.filter(c => canCreateIn(c) || c.id === original.calendarId);
  const moving = managed && draft.calendarId !== original.calendarId;
  const markedOutOfOffice = calendars.find(c => c.outOfOffice);
  const outOfOfficeFixed = draft.kind === 'away' && !!markedOutOfOffice && draft.calendarId === markedOutOfOffice.id;
  // Guests of a Google event change here as in Google Agenda, by its organizer; a partial list from Google stays as it is.
  const googleAttendees = original.googleDetails?.attendees;
  const googleGuestsBefore = useMemo(() => googleGuestEmails(googleAttendees).join(', '), [googleAttendees]);
  const guestsEditable = rights.guests && draft.kind === 'event';
  // The user's own answer, when the event is an invitation from someone else.
  const self = googleWrite && !isOrganizer ? selfAttendee(googleAttendees,
    [homeCalendar?.googleWriteAccount, homeCalendar?.googleReadAccount, homeCalendar?.googlePrimaryAccount, homeCalendar?.googleSource]) : undefined;
  const response = draft.googleResponse ?? (self?.responseStatus && ['accepted', 'declined', 'tentative'].includes(self.responseStatus)
    ? { status: self.responseStatus as GoogleResponse, comment: self.comment } : undefined);
  const optionalGuests = draft.optionalGuests ?? (managed ? (googleAttendees ?? []).flatMap(item => item.optional && item.email ? [item.email] : []) : []);
  const permissions = draft.guestPermissions ?? (managed ? googleGuestPermissions(original.googleDetails) : defaultGuestPermissions);
  const emailList = draft.emailReminders ?? (googleWrite ? (draft.googleDetails?.reminders ?? [])
    .flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []) : []);
  /** Who Google would e-mail about a change: the guests before and after it, but not the account that sends. */
  const notifyAudience = (entry: Entry) => googleWrite ? guestEmails([googleGuestsBefore, entry.googleGuests ?? ''].join(','))
    .filter(email => email.toLowerCase() !== homeCalendar?.googleWriteAccount?.toLowerCase()) : [];
  // What the editor shows without any change, to tell whether a save reaches Google.
  const baseline = useMemo(() => {
    const shown = editedGoogleEntry(original, initial, initial, fieldsLocked);
    return shown.googleDetails && !shown.googleAlertOverride ? applyGoogleReminders(shown, shown.googleDetails) : shown;
  }, [original, initial, fieldsLocked]);
  // Only the organizer is asked; a guest's answer always reaches the organizer, as in Google Agenda.
  const asksNotify = (entry: Entry) => {
    if (!isOrganizer || !notifyAudience(entry).length) return false;
    if (entry.calendarId !== original.calendarId) return true;
    try { return editReachesGoogle(baseline, entry, true); } catch { return true; }
  };
  const guestCalendar = (review ? shows('guests') : advanced) && (!managed || guestsEditable) && draft.kind === 'event' ? draft.calendarId ?? undefined : undefined;
  const { value: localGuestSuggestions } = useLocalQuery(guestCalendar, revision,
    () => loadGuestSuggestions(guestCalendar!));
  const changeGuests = useCallback((guests: string, contacts: ContactSuggestion[]) => set(current =>
    ({ ...current, ...(managed ? { googleGuests: guests } : { guests }), guestContacts: rememberGuests(guests, current.guestContacts, contacts) })), [managed]);
  const enrichGuests = useCallback((contacts: ContactSuggestion[]) => set(current =>
    ({ ...current, guestContacts: rememberGuests(managed ? current.googleGuests ?? googleGuestsBefore : current.guests, current.guestContacts, contacts) })),
  [managed, googleGuestsBefore]);
  const alerts = entryAlerts(draft, calendar);
  const wakes = isAlarm ? draft.enabled : alerts.alarm;
  const notifies = alerts.notification;
  const reviewed = oneAlarm ? eventAlarms(draft).find(alarm => alarm.id === review?.alarmId) : undefined;
  const timelineTitles = timelineTitleOptions(draft).map(({ id, label }) => ({ id, label }));
  const notificationOffsets = draft.offsets.length ? draft.offsets : [0];
  const orderedNotificationOffsets = [...new Set(notificationOffsets)].sort((a, b) => a - b);
  const alarmNow = DateTime.local();
  const savedAlarm = isAlarm && existing && !proposal && !changedByUser(edited, initial);
  /** The draft as saving it leaves its alarms: a new one, or one changed, is on. The Assistant did that in its own proposal. */
  const withAlarmsOn = (entry: Entry) => proposal || switchedOff ? entry : existing ? saveAlarmEdits(initial, entry) : isAlarm ? { ...entry, enabled: true } : entry;
  /** The clock alarm with the day it is saved with. */
  const datedAlarm = (entry: Entry) => onItsRing(original, alarmToSave(entry, original, !existing), existing ? heldRings() : []);
  // What the alarm will do once saved. A proposal keeps the date the Assistant gave it.
  const nextRing = savedAlarm ? nextAlarmFiring(original, alarmNow)?.at : isAlarm
    ? nextAlarmFiring(proposal ? { ...draft, enabled: true } : datedAlarm(withAlarmsOn(draft)), alarmNow)?.at : undefined;
  // Until edited, a snoozed alarm says when it rings again; and also then, if that is all it still has.
  const snooze = savedAlarm || isAlarm && existing && !proposal && nextRing === undefined ? pendingSnooze(original.id) : undefined;
  const upcomingRing = savedAlarm ? snooze?.at ?? (original.enabled ? nextRing : undefined) : undefined;
  // It is off also when its only ring already came, unless a pause is what holds it.
  const offAlarm = savedAlarm && !snooze && (!original.enabled || nextRing === undefined && !isAlarmPaused(alarmPauseWindow(original, original.zone), +alarmNow));
  const reviewedOn = isAlarm ? withAlarmsOn(draft).enabled : eventAlarms(withAlarmsOn(draft)).find(alarm => alarm.id === reviewed?.id)?.alarmEnabled !== false;
  const attendance = attendanceFor(draft);
  const zoneText = useMemo(() => otherZoneText({ startDay: draft.startDay, endDay: draft.endDay, startTime: draft.startTime, endTime: draft.endTime, zone: draft.zone, allDay: draft.allDay }),
    [draft.startDay, draft.endDay, draft.startTime, draft.endTime, draft.zone, draft.allDay]);
  const goesToGoogle = !proposal && existing && leavesLife(original, calendar);
  const awayForGoogle = draft.kind === 'away' && (newOutOfOffice || goesToGoogle) && !!calendar?.googleSource;
  const canPublish = !proposal && (!existing || goesToGoogle) && (draft.kind === 'event' && !!calendar?.googleWritable ||
    awayForGoogle && !!calendar?.googlePrimaryWritable && isWorkspaceAccount(calendar?.googlePrimaryAccount));
  const awayBlocked = awayForGoogle && !canPublish && calendar ? outOfOfficeBlock(calendar) : undefined;
  const canPublishMeet = canPublish && draft.kind === 'event' && !!calendar?.googleMeetSupported;
  // Notifications and color that end up in Google: a synced event, a creation on its way or a new event for Google.
  const googleBound = googleWrite || !!original.googlePending || canPublish;
  // Google's e-mail reminders share Google's limit with the screen notifications.
  const emailsShown = googleBound && draft.kind !== 'away';
  const notificationLimit = googleBound ? googleReminderLimit - emailList.length : 6;
  const setEmails = (minutes: number[]) => update('emailReminders', [...new Set(minutes)]);
  const setOffsets = (minutes: number[]) => update('offsets', [...new Set(minutes)]);
  // Answering an invitation saves at once, as in Google Agenda; a series asks which events the answer is for.
  const answer = (status: GoogleResponse) => {
    copying.current = false;
    void submit({ ...draft, googleResponse: { status, comment: response?.comment, email: self?.email } });
  };
  const canAddMeet = !proposal && !editBlock && draft.kind === 'event' && !!draft.googleEventId && !!calendar?.googleMeetSupported;
  const meetLink = /^https:\/\/meet\.google\.com\//i.test(draft.meeting.trim()) ? draft.meeting.trim() : '';
  const requestMeet = async () => {
    setBusy(true); setError(undefined);
    try { await createMeet?.(draft.id); }
    catch (error) { setError(saveError(error)); }
    finally { setBusy(false); }
  };
  // In an agenda the Life can write to, changed notifications go to Google; otherwise they stay in the Life.
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => {
    const notification = key === 'offsets' || key === 'notificationTime';
    if (notification) setNotificationsTouched(true);
    set(d => ({ ...d, [key]: value, ...(d.googleSource && notification ? { googleAlertOverride: !googleWrite } : {}) }));
  };
  const toggleAlert = (alert: 'alarm' | 'notification', value: boolean) => {
    if (alert === 'notification') setNotificationsTouched(true);
    set(d => ({ ...changeEntryAlert(d, calendar, alert, value), ...(d.googleSource && alert === 'notification' ? { googleAlertOverride: !googleWrite } : {}) }));
  };
  const allDayMemory = useRef<AllDayMemory>({ timed: !opened.allDay });
  const changeAllDay = (allDay: boolean) => {
    const { entry, memory } = switchAllDay(edited, allDay, { counted: googleBound && entryAlerts(edited, calendar).notification,
      minutes: calendarDefaults(defaults, calendar).event.duration }, allDayMemory.current);
    allDayMemory.current = memory;
    set(entry);
  };
  // A commitment still being created takes the defaults of the agenda chosen for it.
  const changeCalendar = (id: string | null) => set(d => ({
    ...(!existing && !proposal && d.kind === 'event' ? switchDefaults(d, calendarDefaults(defaults, calendar),
      calendarDefaults(defaults, calendars.find(c => c.id === id))) : d), calendarId: id }));
  const changeColor = (color: string) => set(d => googleWrite ? { ...d, color, googleColorChoice: color ? googleColorId(color) : null } : { ...d, color });
  const editAlarm = (alarm: EventAlarm, clearSkippedDay?: boolean) => set(d => {
    if (d.kind === 'alarm') {
      const { id: _id, text: _text, ...settings } = alarm;
      return { ...d, ...settings, ...(clearSkippedDay ? { skipDay: '' } : {}) };
    }
    return { ...d, alarms: eventAlarms(d).map(item => item.id === alarm.id ? alarm : item) };
  });
  const addAlarm = () => {
    const alarm = newEventAlarm(device.newId(), eventAlarmDefaults(calendarDefaults(defaults, calendar)));
    set(d => ({ ...d, alarms: [...eventAlarms(d), alarm] }));
    setExpandedAlarm(alarm.id);
  };
  const toggleWeekday = (weekday: number) => set(d => {
    const days = standaloneWeekdays(d);
    const weekdays = (days.includes(weekday) ? days.filter(day => day !== weekday) : [...days, weekday]).sort((a, b) => a - b);
    return { ...d, weekdays, frequency: weekdays.length ? 'weekly' : 'none', interval: 1, until: '' };
  });
  const changeKind = (kind: (typeof kinds)[number]) => {
    const preferred = kind === 'away' ? preferredOutOfOfficeCalendar(calendars) : undefined;
    set(d => {
      if (d.kind === kind) return d;
      return kind === 'away'
        ? { ...d, kind, calendarId: existing ? preferred?.id ?? d.calendarId : null, title: d.title.trim() ? d.title : labels.away }
        : { ...d, kind, calendarId: d.calendarId ?? original.calendarId };
    });
  };
  // What the Assistant changes in a saved series is placed by the series itself, once its reach is chosen.
  const placedLater = !!proposal && existing && repeats(series);
  const place = (placed: ReturnType<typeof changeRule>) => { setPutOff(placed.putOff); set(placed.entry); };
  // A saved series keeps its rule and goes along with its days, unless the rule is being changed too.
  const startDate = (startDay: string) => place(!isAlarm && !placedLater && (!existing || changesRepeat())
    ? changeStart(edited, startDay) : { entry: startingOn(edited, startDay) });
  const changeRepeat = (values: RepeatValues | 'imported') => {
    setKeepImportedRepeat(values === 'imported');
    if (values !== 'imported' && !placedLater) { place(changeRule(edited, values, putOff)); return; }
    const { frequency, interval, weekdays, until, count, monthlyWeek } = values === 'imported' ? series : values;
    place({ entry: { ...onChosenDay(edited, putOff), frequency, interval, weekdays, until, count, monthlyWeek } });
  };
  const startTime = (v: string) => set(d => {
    const previousStart = DateTime.fromISO(`${d.startDay}T${d.startTime}`, { zone: d.zone });
    const previousEnd = DateTime.fromISO(`${d.endDay}T${d.endTime}`, { zone: d.zone });
    // Moving the start keeps the event's length, as calendar apps do.
    const duration = +previousEnd > +previousStart ? +previousEnd - +previousStart : 3_600_000;
    const proposed = DateTime.fromISO(`${d.startDay}T${v}`, { zone: d.zone }).plus({ milliseconds: duration });
    return { ...d, startTime: v, ...(isAlarm ? {} : { endDay: dayKey(proposed), endTime: proposed.toFormat('HH:mm') }) };
  });
  const sameRule = keepImportedRepeat === !!series.icalSeries;
  const submit = async (asked = draft, send = false, invite?: { sender?: string; quiet?: boolean }) => {
    if (review && !guestQuery.trim() && sameRule && !changedByUser(edited, initial)) { review.skip(); return; }
    // An alarm opened and saved as it was stays as it was, also off.
    if (savedAlarm) { close(); return; }
    if (gone || deleted) { setError(deleted ? deletedText : goneText); return; }
    const entry = withAlarmsOn(asked);
    const pendingGuests = (!managed || guestsEditable) && entry.kind === 'event' ? guestEmails(guestQuery) : [];
    if (pendingGuests.some(email => !isGuestEmail(email))) { setError('Informe um e-mail válido ou selecione um contato.'); return; }
    const guests = !managed && pendingGuests.length ? guestEmails([entry.guests, ...pendingGuests].join(',')).join(', ') : entry.guests;
    const googleGuests = managed && pendingGuests.length
      ? guestEmails([entry.googleGuests ?? googleGuestsBefore, ...pendingGuests].join(',')).join(', ') : entry.googleGuests;
    if (googleGuests !== undefined && guestEmails(googleGuests).some(email => !isGuestEmail(email))) { setError('Confira os e-mails dos participantes.'); return; }
    const guestContacts = !managed && entry.kind === 'event' && (entry.guestContacts || pendingGuests.length)
      ? rememberGuests(guests, entry.guestContacts, localGuestSuggestions ?? noGuests) : entry.guestContacts;
    const title = entry.title.trim() || (entry.kind === 'alarm' ? defaultAlarmTitle : '');
    const timed: Entry = { ...entry, guests, guestContacts, title, zone: entry.zone.trim(), ...(googleGuests !== undefined ? { googleGuests } : {}),
      ...(entry.alarmGroup !== undefined && { alarmGroup: alarmGroupName(entry.alarmGroup) }),
      ...(entry.alarms && { alarms: entry.alarms.map(alarm => alarm.alarmGroup === undefined ? alarm
        : { ...alarm, alarmGroup: alarmGroupName(alarm.alarmGroup) }) }),
      ...(isAlarm ? { endDay: entry.startDay, alarmTime: entry.startTime, allDay: false } : {}) };
    const normalized = withCountedUntil(!proposal && isAlarm ? datedAlarm(timed)
      : existing || proposal ? timed : copyToSave(original, timed));
    // Which of the series it is for is asked only later: one occurrence alone goes to any day.
    const invalid = validateEntry(proposal?.occurrenceOnly || scoped && !changesRepeat() ? withoutLimits(normalized) : scoped ? { ...normalized, until: '' } : normalized);
    const unassigned = existing && original.calendarId === null && normalized.calendarId === null;
    if (invalid || (!isAlarm && !calendar && !unassigned)) { setError(invalid || 'Selecione uma agenda.'); return; }
    if (awayBlocked) { setError(awayBlocked); return; }
    if (!proposal && !existing && calendar && !canCreateIn(calendar)) { setError('Esta agenda é só para leitura. Escolha outra agenda.'); return; }
    if (proposal) {
      try {
        const entry = reviewedProposal(original, { entry: normalized, keepImportedRepeat }, proposal.occurrenceOnly);
        proposal.apply({ entry, keepImportedRepeat });
        close();
      } catch (failure) { setError(saveError(failure)); }
      return;
    }
    if (send && !invite && normalized.kind === 'event' && normalized.guests.trim()) {
      const emails = guestEmails(normalized.guests);
      if (!emails.length || emails.some(email => !isGuestEmail(email))) { setError('Confira os e-mails dos participantes.'); return; }
      if (!calendar?.googleWriteAccount) { setError('Confirme a conta de envio em Agendas → Google Agenda.'); return; }
      setError(undefined);
      setInviteConfirmation({ entry: normalized, sender: calendar.googleWriteAccount, calendar: calendar.name, emails });
      return;
    }
    // A series that goes to Google goes whole, as its agenda says: there is no part of it to choose.
    if (scoped && !send) {
      setError(undefined);
      if (!pendingGuests.length && statusOnly()) {
        // A status belongs to this occurrence alone: there is no reach to choose.
        void applyRecurring({ action: 'save', scope: parent ? 'this' : 'all', entry: normalized });
        return;
      }
      const start = startingScope({ occurrence: !!(selected || parent), movesAgenda: normalized.calendarId !== original.calendarId, changesRepeat: changesRepeat(),
        wholeSeriesOnly: !parent && wholeSeriesOnly(normalized), organizes: isOrganizer });
      setConfirmation({ action: 'save', scope: review && start !== 'all' ? reviewScope(normalized) : start, entry: normalized });
      return;
    }
    const adjusted = settleEdit(original, original.icalSeries && !keepImportedRepeat ? { ...normalized, icalSchedule: undefined, icalSeries: undefined } :
      !fieldsLocked ? editImportedTiming(original, normalized) : normalized);
    if (!review && normalized.googleNotify === undefined && asksNotify(adjusted)) {
      setError(undefined);
      setNotifyPrompt({ action: 'save', run: notify => void submit({ ...entry, googleNotify: notify }) });
      return;
    }
    setBusy(true); setError(undefined);
    try {
      // A new agenda first: the other changes then go to the event where it now is. A series goes with the days moved or deleted in it.
      if (moving && adjusted.calendarId) await moveCalendar?.(original.id, adjusted.calendarId, !!adjusted.googleNotify);
      await (send ? publish?.(adjusted, canPublishMeet && addMeet, !!invite?.sender || !!invite?.quiet, invite?.sender, invite?.quiet,
        scoped || strandedSeries && !parent ? { series, original, occurrence: selected, scope: 'all', edited: onChosenDay(adjusted, putOff), keepImportedRepeat } : undefined) : save?.(adjusted));
      await afterSaving(adjusted);
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  const statusOnly = () => {
    const rest = (entry: Entry) => ({ ...entry, status: undefined, occurrenceStatuses: undefined });
    return sameRule && changedByUser(edited, initial) && !changedByUser(rest(edited), rest(initial));
  };
  /** What changed, when it is only the status or the alarms and stays in the records that already exist: such a change can go back. */
  const inPlace = (entry: Entry, scope: RecurringScope) => sameRule && (scope === 'all' || scope === 'this' && !!parent)
    && (!series.googleSource || statusOnly() || wholeSeriesOnly(entry)) ? statusOrAlarms(edited, initial, entry) : undefined;
  /**
   * In a Google series, what exists only in the Life (alarms, Timeline, status) changes the whole series, or only an
   * occurrence Google already keeps apart.
   */
  const wholeSeriesOnly = (entry?: Entry) => {
    if (!entry || !series.googleSource) return false;
    try { return !editReachesGoogle(baseline, entry, true); } catch { return false; }
  };
  const reviewScope = (entry?: Entry): RecurringScope => wholeSeriesOnly(entry) || !isOrganizer || !(reached || parent) ? 'all' : 'following';
  const applyRecurring = async (choice = confirmation, notify?: boolean, sure = false) => {
    if (!choice) return;
    const { scope, entry, action } = choice;
    setConfirmation(undefined); setError(undefined);
    const movingSeries = !!entry && entry.calendarId !== original.calendarId;
    if (movingSeries && scope !== 'all') { setError('A agenda muda para a série inteira. Escolha Todos os eventos.'); return; }
    if (scope === 'until' && !rangeCount(choice)) { setError('Nenhuma ocorrência da série neste período.'); return; }
    if ((scope === 'until' || scope === 'this') && entry && changesRepeat()) {
      setError(`A repetição não muda só ${scope === 'this' ? 'neste evento' : 'até uma data'}. Escolha Este e os eventos seguintes ou Todos os eventos.`);
      return;
    }
    const change: RecurringAction = { series, original, occurrence: reached, scope, keepImportedRepeat,
      // The series itself finds its first day: counted from the one a rule put off, its other days would move too.
      edited: entry && scope === 'all' ? onChosenDay(entry, putOff) : entry };
    if (action === 'save' && !sure && series.googleSource) {
      setBusy(true);
      try {
        const days = await daysStartingOver(change);
        if (days) { setStartOver({ days, run: () => void applyRecurring(choice, notify, true) }); return; }
      } catch (e) { setError(saveError(e)); return; } finally { setBusy(false); }
    }
    const asks = !review && (action === 'delete' ? notifyAudience(draft).length > 0 : !!entry && asksNotify(entry));
    if (asks && notify === undefined) {
      setNotifyPrompt({ action, run: value => void applyRecurring(choice, value, true), occurrences: scope === 'until' ? rangeCount(choice) : undefined });
      return;
    }
    setBusy(true);
    try {
      const complete: RecurringAction = { ...change, edited: change.edited && notify !== undefined ? { ...change.edited, googleNotify: notify } : change.edited,
        newId: entry && scope !== 'all' ? device.newId() : undefined, ...(action === 'delete' && notify ? { notify } : {}),
        ...(scope === 'until' ? { untilDay: choice.untilDay } : {}) };
      // A series of the Life moves with the change itself; one of Google moves first, and the change goes to where it now is.
      const moved = movingSeries && managed && entry.calendarId ? await moveCalendar?.(series.id, entry.calendarId, !!notify, original.recurrenceId) : undefined;
      await changeRecurring?.(moved ? afterMove(complete, moved) : complete, entry && inPlace(entry, scope), moved && original.calendarId || undefined);
      await afterSaving(entry, complete);
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  // How many occurrences the series draws through the chosen day, with the opened one; the others already kept apart come on top.
  const rangeCount = (choice: NonNullable<typeof confirmation>) => {
    try { return recurringRange({ series, original, occurrence: reached, scope: 'until', untilDay: choice.untilDay }, parent ? [original] : []).length; }
    catch { return 0; }
  };
  const changesRepeat = () => !sameRule || (['frequency', 'interval', 'weekdays', 'until', 'count', 'monthlyWeek'] as const).some(key => JSON.stringify(edited[key]) !== JSON.stringify(initial[key]));
  /** The commitment without the alarm under review. */
  const alarmRemoved = () => {
    const entry = managed ? baseline : initial;
    return { ...entry, ...withoutEventAlarm(entry, review!.alarmId!, calendar) };
  };
  /** The reservation of the decoration this commitment is, when the whole of it is what would be deleted. */
  const decoration = oneAlarm ? undefined : decorationCode(original);
  const deleteRecord = () => {
    copying.current = false;
    setError(gone ? goneText : undefined);
    if (gone) return;
    if (scoped || strandedSeries && !oneAlarm) {
      const entry = oneAlarm ? alarmRemoved() : undefined;
      setConfirmation({ action: 'delete', scope: review ? reviewScope(entry) : reached || parent ? 'this' : 'all', entry });
      return;
    }
    if (review && isAlarm && repeats(original)) { setRemovingAlarm(true); return; }
    if (decoration) setPrompt('decoration');
    // As in Google Agenda, deleting an event with guests asks only whether to e-mail them.
    else if (!review && notifyAudience(draft).length) removeRecord();
    else setPrompt('delete');
  };
  const removeRecord = (removed?: RemovedDecoration) => {
    if (!review && notifyAudience(draft).length) setNotifyPrompt({ action: 'delete', run: notify => finish(remove?.(draft.id, notify, removed)) });
    else finish(remove?.(draft.id, undefined, removed));
  };
  /** Runs a change that closes the editor, or shows why it did not go through. */
  const finish = (job?: Promise<void>) => {
    if (!job) return;
    setBusy(true); setError(undefined);
    void job.then(close, failure => { setError(saveError(failure)); setBusy(false); });
  };
  const secondaryAction = draft.googlePending ? <Button title="Interromper envio" variant="secondary" disabled={busy} onPress={() => setPrompt('interrupt')} />
    : existing && (!managed || googleWrite) ? <Button variant="danger" title="Excluir" disabled={busy} onPress={deleteRecord} /> : null;

  const putOffNote = putOff?.to === draft.startDay && <Txt size={13} color={t.accent}>{putOffText(putOff)}</Txt>;

  return <View style={s.screen}><ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    {review && !(isEvent && fieldsLocked) ? null : draft.googlePending ? <Section title="Envio ao Google pendente">
      <Txt muted size={13}>{draft.googlePending.problem || 'O compromisso já está no Life e será enviado quando houver conexão e permissão.'}</Txt>
    </Section> : managed && <Txt size={13} muted>{editBlock ?? (googleWrite
      ? 'Evento do Google Agenda. O que você muda aqui também muda no Google Agenda.'
      : 'Evento de uma agenda Google que não recebe alterações do Life. O que você muda aqui fica só no Life.')}</Txt>}
    {draft.googlePush && !review && <Card>
      <Txt size={13} muted>{draft.googlePush.problem || 'Alterações aguardando envio ao Google Agenda.'}</Txt>
      {!draft.googlePush.moving && <Button title="Desfazer mudança pendente" icon="arrow-undo-outline" variant="secondary" disabled={busy} onPress={() => setPrompt('undo')} />}
    </Card>}
    {!isAlarm && !managed && !proposal && !review && <View style={s.wrap}>{kinds.map(kind => <Chip key={kind} text={labels[kind]} selected={kind === draft.kind}
      onPress={() => changeKind(kind)} />)}</View>}
    {shows('enabled') && review?.alarmId && <Card>
      <Toggle label="Ligado" value={reviewedOn} onChange={active => {
        setSwitchedOff(!active);
        set(d => setAlarmActive(d, reviewed ?? eventAlarms(d)[0], active));
      }} />
    </Card>}
    {isEvent && shows('title') && <Field label="Título" placeholder="Adicionar título" value={draft.title} editable={!fieldsLocked} onChangeText={v => update('title', v)} maxLength={140}
      autoFocus={!existing && !proposal && !original.title} />}
    {isEvent && shows('calendar') && <Section title="Agenda">
      <CalendarPicker calendars={pickerCalendars} selected={draft.calendarId} allowUnassigned={existing && original.calendarId === null}
        readOnly={managed && !canMove || outOfOfficeFixed} change={changeCalendar} />
      {canMove && pickerCalendars.length > 1 && <Txt size={12} muted>{series.icalSeries || repeats(series)
        ? 'Mudar a agenda move a série inteira no Google Agenda, para outra agenda da mesma conta.'
        : 'Mudar a agenda move o evento no Google Agenda, para outra agenda da mesma conta.'}</Txt>}
      {outOfOfficeFixed && <Txt size={12} muted>Agenda escolhida para o Fora do escritório em Agendas.</Txt>}
      {awayBlocked && <Txt size={12} color={t.danger}>{awayBlocked}</Txt>}
      {strandedInGoogle && goesToGoogle && <Txt size={12} muted>{canPublish ? 'Este compromisso está só no Life, dentro de uma agenda do Google. Salvar envia ao Google Agenda.'
        : 'Este compromisso está só no Life, dentro de uma agenda do Google.'}</Txt>}
      {!managed && !pickerCalendars.length && <Txt size={12} muted>Nenhuma agenda recebe compromissos. Autorize o envio em Agendas → Google Agenda ou crie uma agenda local.</Txt>}
      {canPublish && <View style={[s.row, { gap: 6 }]}><Icon name="cloud-upload-outline" size={15} color={t.muted} />
        <View style={{ flex: 1 }}><Txt size={12} muted>{scoped ? 'Ao salvar, a série inteira vai para o Google Agenda.' : 'Ao salvar, o compromisso vai direto para o Google Agenda.'}</Txt></View></View>}
      {newOutOfOffice && <Toggle label="Recusar apenas novos convites em conflito" value={draft.awayDeclineNew !== false}
        hint={canPublish ? 'Vale após o envio ao Google. As reuniões já marcadas são preservadas.'
          : 'Conecte a conta de trabalho e autorize o envio pela agenda principal.'}
        onChange={v => update('awayDeclineNew', v)} />}
    </Section>}
    {oneAlarm || !shows('schedule') ? null : isAlarm ? <>
      <TimeField hero label="Horário do despertador" value={draft.startTime} change={startTime} />
      {proposal && <View style={s.row}><DateField label="Data inicial" value={draft.startDay} change={startDate} /></View>}
    </> : <Section title="Data e horário">
      {fieldsLocked ? <Txt>{momentText(draft)}</Txt>
      : <><Toggle label="Dia inteiro" value={draft.allDay} onChange={changeAllDay} />
        <View style={s.row}><DateField label="Início" value={draft.startDay} change={startDate} />{!draft.allDay && <TimeField label="Hora inicial" value={draft.startTime} change={startTime} />}</View>
        <View style={s.row}><DateField label={draft.allDay ? 'Último dia' : 'Término'} value={draft.endDay} change={v => update('endDay', v)} />{!draft.allDay && <TimeField label="Hora final" value={draft.endTime} change={v => update('endTime', v)} />}</View></>}
      {putOffNote}
      {!!zoneText && <Txt size={13} muted>{zoneText}</Txt>}
    </Section>}
    {oneAlarm || !shows('repeat') ? null : isAlarm ? <>
      <WeekdayCircles selected={standaloneWeekdays(draft)} toggle={toggleWeekday} />
      {!review && <View style={[s.between, { paddingHorizontal: 4 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt bold>{snooze?.postponedFrom ? 'Toque deslocado' : 'Próximo alarme'}</Txt>
          <Txt muted size={13}>{snooze ? `${snooze.postponedFrom ? 'Deslocado' : 'Em soneca'} · ${nextRingLabel(DateTime.fromMillis(snooze.at), DateTime.local())}`
            : offAlarm ? offLabel(ringIfOn(original, eventAlarms(original)[0], alarmNow)?.at, alarmNow)
            : nextRing ? nextRingLabel(DateTime.fromMillis(nextRing), DateTime.local()) : 'Sem disparo previsto'}</Txt>
          {rings && upcomingRing !== undefined &&
            <MoveButton title={alarmTitle(original, eventAlarms(original)[0])} source={original.id} at={upcomingRing}
              waiting={!!snooze} postponedFrom={snooze?.postponedFrom} apply={rings.move} />}
          {rings && savedAlarm && !snooze && <RingAgainButton entry={original} alarm={eventAlarms(original)[0]} apply={rings.ringAgain} />}
        </View>
        <Txt muted size={13}>{repeatLabel(draft)}</Txt>
      </View>}
    </> : !proposal?.occurrenceOnly && <Section title="Repetição">
      {fieldsLocked || draft.icalParentId ? <View style={[s.row, { minHeight: 44 }]}>
        <Icon name="repeat-outline" size={18} color={t.muted} />
        <View style={s.screen}><Txt muted>{draft.icalParentId ? `Ocorrência de uma série · ${seriesRepeatText}` : draft.icalSeries ? seriesRepeatText
          : repeatSummary(draft, draft.startDay)}</Txt></View>
      </View> :
        <RepeatField entry={draft} imported={series.icalSeries ? { selected: keepImportedRepeat, text: seriesRepeatText, limit: seriesLimit(series), rule: seriesRule } : false} change={changeRepeat} />}
      {!shows('schedule') && putOffNote}
      {!managed && series.icalSeries && !keepImportedRepeat && <Txt muted size={12}>A nova regra substitui a repetição importada. As ocorrências já alteradas ficam como compromissos avulsos.</Txt>}
      {googleWrite && series.icalSeries && !keepImportedRepeat && <Txt muted size={12}>A nova regra substitui a repetição da série no Google Agenda.</Txt>}
    </Section>}
    {isEvent && shows('status') && <Section title={statusKey ? 'Status desta ocorrência' : 'Status'}>
      <ChoiceField label="Status" icon="flag-outline" value={eventStatus(draft, statusKey)} options={statusOptions}
        change={status => set(current => statusKey
          ? { ...current, occurrenceStatuses: { ...current.occurrenceStatuses, [statusKey]: status } }
          : { ...current, status })} />
    </Section>}
    {oneAlarm ? reviewed && <AlarmControls entry={draft} alarm={reviewed} change={editAlarm} fields={review.fields} />
    : isAlarm ? <AlarmControls entry={draft} alarm={eventAlarms(draft)[0]} standalone change={editAlarm} fields={alarmFields} nameRow={shows('title') &&
      <View style={[s.row, { minHeight: 58, paddingHorizontal: 16, gap: 12 }]}>
        <Icon name="pricetag-outline" size={22} color={t.accent} />
        <Txt bold>Nome</Txt>
        <TextInput accessibilityLabel="Nome do despertador" value={draft.title} onChangeText={v => update('title', v)} maxLength={140}
          placeholder={defaultAlarmTitle} placeholderTextColor={t.muted} returnKeyType="done"
          style={{ flex: 1, minHeight: 48, textAlign: 'right', color: t.text, fontSize: 15 }} />
      </View>} /> : shows('alarm') && <Card>
      <Toggle label="Tocar como despertador" hint="Toca em tela cheia, como um alarme." value={wakes} onChange={v => toggleAlert('alarm', v)} />
    </Card>}
    {isEvent && shows('alarm') && wakes && <EventAlarmCards entry={draft} alarms={eventAlarms(draft)} saved={eventAlarms(withAlarmsOn(draft))} now={alarmNow} expanded={expandedAlarm} expand={setExpandedAlarm}
      change={editAlarm} remove={id => set(d => ({ ...d, alarms: eventAlarms(d).filter(item => item.id !== id) }))} add={addAlarm} />}
    {isEvent && shows('notification') && <Card>
      <Toggle label="Notificar" value={notifies} onChange={v => toggleAlert('notification', v)} />
      {notifies && calendar && !calendarNotifies(calendar) && <Txt size={12} muted>As notificações da agenda {calendar.name} estão desativadas, então este compromisso não notifica no Life. Para notificar, ligue em Agendas.</Txt>}
      {draft.googleSource && <Txt size={12} muted>{!googleWrite
        ? 'Esta agenda não recebe alterações do Life (somente leitura ou envio não autorizado). As notificações ficam só no Life.'
        : draft.googleAlertOverride ? 'Estas notificações estão só no Life. Ao mudar qualquer uma, elas passam a valer também no Google Agenda.'
          : 'Sincronizadas com os lembretes do Google Agenda.'}</Txt>}
      {!draft.googleSource && googleBound && <Txt size={12} muted>As notificações vão para o Google Agenda junto com o compromisso.</Txt>}
      {googleWrite && draft.googleAlertOverride && <Button title="Enviar ao Google Agenda" icon="cloud-upload-outline" variant="secondary" onPress={() => {
        setNotificationsTouched(true);
        set(current => ({ ...current, googleAlertOverride: false }));
      }} />}
      {draft.googleDetails && draft.googleAlertOverride && <Button title="Usar lembretes do Google" variant="secondary" onPress={() => {
        setNotificationsTouched(false);
        set(current => ({ ...applyGoogleReminders(current, draft.googleDetails), googleAlertOverride: false }));
      }} />}
      {notifies && <>
        {draft.allDay && <TimeField label="Hora da notificação" value={draft.notificationTime ?? draft.alarmTime} change={v => update('notificationTime', v)} />}
        <AdvanceList values={orderedNotificationOffsets} full={orderedNotificationOffsets.length >= notificationLimit} fresh={0}
          replace={(old, next) => setOffsets(notificationOffsets.map(n => n === old ? next : n))} add={minutes => setOffsets([...notificationOffsets, minutes])}
          remove={orderedNotificationOffsets.length > 1 ? offset => setOffsets(notificationOffsets.filter(n => n !== offset)) : undefined}
          labels={{ item: position => orderedNotificationOffsets.length > 1 ? `Antecedência ${position}` : 'Antecedência da notificação',
            remove: position => `Remover notificação ${position}`, add: 'Adicionar outra notificação', adding: 'Nova antecedência' }} />
      </>}
      {emailsShown && <>
        <Txt size={13} bold>Avisos por e-mail</Txt>
        <AdvanceList values={emailList} full={(notifies ? orderedNotificationOffsets.length : 0) + emailList.length >= googleReminderLimit} fresh={draft.allDay ? 1440 : 30}
          replace={(old, next) => setEmails(emailList.map(item => item === old ? next : item))} add={minutes => setEmails([...emailList, minutes])}
          remove={minutes => setEmails(emailList.filter(item => item !== minutes))}
          labels={{ item: position => `E-mail ${position}`, remove: position => `Remover aviso por e-mail ${position}`,
            add: 'Adicionar aviso por e-mail', adding: 'Novo aviso por e-mail' }} />
        <Txt size={12} muted>{draft.allDay ? 'O Google Agenda manda o e-mail contando a partir da meia-noite do dia do evento.' : 'O Google Agenda manda o e-mail para a sua conta.'}</Txt>
      </>}
    </Card>}
    {isEvent && shows('attendance') && <Section title="Modalidade">
      <ChoiceField label="Modalidade" icon="location-outline" value={attendance} options={modalities} change={v => update('attendance', v)} />
    </Section>}
    {review && isEvent && shows('timeline') && attendance !== 'inPerson' && <Txt muted>Só compromissos presenciais entram no Cronograma, e este é online.</Txt>}
    {isEvent && shows('timeline') && attendance === 'inPerson' && <Section title="Cronograma">
      <Toggle label="Mostrar no cronograma" value={draft.includeInTimeline ?? timelineDefault ?? false}
        onChange={value => update('includeInTimeline', value)} />
      {(draft.includeInTimeline ?? timelineDefault ?? false) && (timelineTitles.length > 1
        ? <ChoiceField label="Título exibido" icon="text-outline" row
          value={timelineTitles.some(option => option.id === draft.timelineTitle) ? draft.timelineTitle! : ''}
          options={timelineTitles} change={value => update('timelineTitle', value || undefined)} />
        : <Txt size={12} muted>Para usar o título de um despertador no cronograma, escreva um texto nele.</Txt>)}
    </Section>}
    {self && !review && draft.kind === 'event' && <Section title="Sua resposta">
      <View style={s.wrap}>{responses.map(({ id, label }) => <Chip key={id} text={label} selected={response?.status === id}
        onPress={() => answer(id)} />)}</View>
      {response && <Field label="Nota para o organizador (opcional)" value={response.comment ?? ''} maxLength={500}
        onChangeText={comment => set(d => ({ ...d, googleResponse: { status: response.status, comment, email: self?.email } }))} />}
      <Txt size={12} muted>A resposta vai para o Google Agenda e o organizador é avisado. Salve para enviar uma nota.</Txt>
    </Section>}
    {isEvent && shows('location', 'description', 'meeting', 'guests', 'privacy') && <Section title="Detalhes">
      {shows('location') && <Field label="Local" value={draft.location} editable={!fieldsLocked} onChangeText={v => update('location', v)} />}
      {shows('description') && <Field label="Descrição" value={draft.description} editable={!fieldsLocked} multiline onChangeText={v => update('description', v)} />}
      {!review && <DescriptionLinks description={original.description} except={draft.meeting.trim()} />}
      {shows('meeting') && <>
      {meetLink && <Button title="Abrir Google Meet" icon="videocam-outline" variant="secondary"
        onPress={() => void Linking.openURL(meetLink).catch(() => setError('Não foi possível abrir o Google Meet.'))} />}
      {googleWrite && isOrganizer && !editBlock && !proposal && !!draft.meeting && <Button title="Remover videochamada" icon="close-outline" variant="secondary"
        onPress={() => update('meeting', '')} />}
      {googleWrite && !draft.meeting && !!original.meeting && <Txt size={13} muted>A videochamada será removida ao salvar. Depois, você pode gerar outro link.</Txt>}
      {canPublishMeet && <Toggle label="Gerar link do Google Meet" value={addMeet} onChange={setAddMeet}
        hint="O Google gera o link ao receber o compromisso." />}
      {!meetLink && draft.googleMeetStatus === 'pending' && <Txt size={13} muted>
        {draft.googlePending ? 'O link será solicitado junto com o envio do compromisso.' : 'O Google está preparando o link. Ele aparece após sincronizar.'}
      </Txt>}
      {!meetLink && draft.googleMeetStatus === 'failure' && <Txt size={13} muted>O Google não conseguiu gerar o link.</Txt>}
      {!meetLink && draft.googleMeetStatus !== 'pending' && canAddMeet && <>
        <Button title={draft.googleMeetStatus === 'failure' ? 'Tentar gerar o Google Meet novamente' : 'Gerar link do Google Meet'}
          icon="videocam-outline" variant="secondary" busy={busy} onPress={() => void requestMeet()} />
        {!!draft.icalSeries && <Txt size={13} muted>O link será adicionado à série no Google Agenda.</Txt>}
      </>}
      {!proposal && !meetLink && draft.kind === 'event' && !canPublishMeet && !canAddMeet && !draft.googlePending &&
        <Txt size={13} muted>Para gerar um Meet, use uma agenda Google com permissão de escrita e suporte ao Meet.</Txt>}
      </>}
      {shows('guests') && (!managed || guestsEditable) && draft.kind === 'event' && <GoogleGuestPicker account={proposal ? undefined : calendar?.googleWriteAccount ?? calendar?.googleReadAccount}
        guests={managed ? draft.googleGuests ?? googleGuestsBefore : draft.guests} savedContacts={draft.guestContacts} localContacts={localGuestSuggestions ?? noGuests}
        query={guestQuery} onQuery={setGuestQuery} onChange={changeGuests} onResolve={enrichGuests}
        {...(googleBound && !proposal ? { optional: optionalGuests, onOptional: (emails: string[]) => update('optionalGuests', emails),
          permissions, onPermissions: (value: GuestPermissions) => update('guestPermissions', value) } : {})} />}
      {shows('guests') && googleWrite && draft.kind === 'event' && !guestsEditable && <Txt size={12} muted>{original.googleDetails?.attendeesOmitted
        ? 'O Google enviou só parte da lista de participantes. Mude os participantes no Google Agenda.'
        : 'Só o organizador muda os participantes deste evento.'}</Txt>}
      {!review && <Button variant="secondary" title={advanced ? 'Ocultar mais opções' : 'Mais opções'} onPress={() => setAdvanced(a => !a)} />}
      {(advanced || review) && <>
        {!review && draft.googleDetails && <SyncedGoogleDetails details={draft.googleDetails} account={calendar?.googleReadAccount} meetLink={meetLink} savedContacts={draft.guestContacts} />}
        {shows('guests') && managed && !draft.googleDetails?.attendees?.length && !!draft.guests &&
          <Field label="Participantes no Life" value={draft.guests} editable={false} />}
        {shows('meeting') && <Field label="Link da videoconferência" value={draft.meeting} editable={!managed} keyboardType="url" autoCapitalize="none" onChangeText={v => update('meeting', v)} />}
        {shows('privacy') && (!managed || googleWrite && !fieldsLocked) && <>{!newOutOfOffice && draft.kind !== 'away' && <Toggle label="Ocupado" value={draft.busy} onChange={v => update('busy', v)} />}
        <Txt size={13} bold>Visibilidade</Txt><View style={s.wrap}>{visibilities.map(({ id, label }) => <Chip key={id} text={label} selected={draft.visibility === id} onPress={() => update('visibility', id)} />)}</View>
        {!proposal && <Txt muted size={12}>{googleWrite ? 'Essas opções também mudam no Google Agenda.' : 'Essas opções também são usadas ao enviar o evento ao Google Agenda.'}</Txt>}</>}
      </>}
    </Section>}
    {isEvent && shows('color') && <Section title="Cor do compromisso">
      {googleBound ? <EventColorField palette={googleEventColors} calendarColor={calendar?.color ?? t.accent} change={changeColor}
        value={draft.googleColorChoice === null ? '' : draft.color || draft.googleDetails?.color || ''} />
        : <EventColorField value={draft.color} calendarColor={draft.googleDetails?.color ?? calendar?.color ?? t.accent} change={changeColor} />}
    </Section>}
  </ScrollView>
  <FormActions error={error}>
    {proposal ? <View style={s.wrap}>
      <Button title="Cancelar" onPress={close} variant="secondary" />
      <Button title="Atualizar prévia" icon="checkmark" style={{ flexGrow: 1 }} onPress={() => void submit()} />
    </View> : review ? <View style={s.wrap}>
      {oneAlarm ? <Button variant="danger" title="Excluir" disabled={busy} onPress={deleteRecord} /> : !draft.googlePending && secondaryAction}
      <Button title="Pular" variant="secondary" disabled={busy} onPress={review.skip} />
      <Button title="Salvar" icon="checkmark" busy={busy} style={{ flexGrow: 1 }} onPress={() => void submit(draft, canPublish && draft.calendarId !== original.calendarId)} />
    </View> : <>
      <View style={s.wrap}>
        {secondaryAction}
        {existing && duplicate && canDuplicate(draft, calendar) && <Button title="Duplicar" icon="copy-outline" variant="secondary" disabled={busy} onPress={() => press('copy')} />}
        <Button title={fieldsLocked ? 'Salvar preferências' : 'Salvar'} icon={canPublish ? 'cloud-upload-outline' : 'checkmark'} busy={busy}
          style={{ flexGrow: 1 }} onPress={() => press('save')} />
      </View>
    </>}
  </FormActions>
  {discardDialog}
  {prompt === 'interrupt' && <ConfirmDialog title="Interromper envio?" confirmLabel="Interromper" cancelLabel="Voltar" icon="cloud-offline-outline"
    description={draft.googlePending?.continues ? 'A divisão da série é desfeita: ela volta a ficar como está no Google Agenda, sem o que você mudou nesta parte.'
      : draft.googlePending?.attempted ? 'O compromisso fica no Life. Se uma tentativa anterior já chegou ao Google, o evento também fica lá.' : 'O compromisso fica apenas no Life.'}
    close={() => setPrompt(undefined)} confirm={() => finish(cancelPublish?.(draft.id))} />}
  {prompt === 'delete' && <ConfirmDialog title={oneAlarm ? 'Excluir este despertador?' : 'Excluir este registro?'} description={oneAlarm
    ? 'O compromisso continua na agenda, sem este despertador.' : managed
    ? `O evento também será excluído do Google Agenda${review && notifyAudience(draft).length ? ', sem e-mail aos participantes' : ''}. É preciso estar com internet.`
    : 'A exclusão cancela os alertas futuros desse registro.'}
    confirmLabel="Excluir" danger icon="trash-outline" close={() => setPrompt(undefined)} confirm={() => oneAlarm ? finish(save?.(alarmRemoved())) : removeRecord()} />}
  {prompt === 'decoration' && decoration && <DecorationRemovalDialog close={() => setPrompt(undefined)}
    choose={counted => { setPrompt(undefined); removeRecord({ code: decoration, counted }); }} />}
  {prompt === 'undo' && <ConfirmDialog title="Desfazer a mudança pendente?" confirmLabel="Desfazer" cancelLabel="Voltar" icon="arrow-undo-outline"
    description={draft.googlePush?.after?.length ? 'A divisão da série é desfeita: ela volta a ficar como está no Google Agenda, sem a parte nova.' : 'O evento volta a ficar como está no Google Agenda.'}
    close={() => setPrompt(undefined)} confirm={() => finish(cancelPublish?.(draft.id))} />}
  {inviteConfirmation && <InviteDialog {...inviteConfirmation} close={() => setInviteConfirmation(undefined)} send={quiet => {
    setInviteConfirmation(undefined);
    void submit(inviteConfirmation.entry, true, quiet ? { quiet } : { sender: inviteConfirmation.sender });
  }} />}
  {notifyPrompt && <NotifyGuestsDialog deleting={notifyPrompt.action === 'delete'} emails={notifyAudience(draft)} occurrences={notifyPrompt.occurrences}
    about={notifyPrompt.action === 'save' ? 'O Google Agenda pode avisar os participantes sobre esta alteração.'
      : 'O evento será excluído do Google Agenda. É preciso estar com internet.'}
    close={() => setNotifyPrompt(undefined)} choose={notify => { setNotifyPrompt(undefined); notifyPrompt.run(notify); }} />}
  {removingAlarm && <AlarmRemovalDialog zone={original.zone} close={() => setRemovingAlarm(false)}
    remove={() => { setRemovingAlarm(false); finish(remove?.(draft.id)); }}
    pause={(alarmPause, invalid) => {
      setRemovingAlarm(false);
      if (invalid) setError(invalid);
      else finish(save?.({ ...original, alarmPause, skipDay: '' }));
    }} />}
  {startOver && <StartOverDialog days={startOver.days} move={startOver.run} close={() => setStartOver(undefined)} />}
  {confirmation && <RecurringScopeDialog deleting={confirmation.action === 'delete'} what={oneAlarm ? 'despertador' : 'evento'}
    date={reached || parent ? occurrenceDraft(original, reached).startDay : undefined}
    notes={[...(confirmation.action === 'delete' && managed && !confirmation.entry ? ['Também exclui no Google Agenda.'] : []),
      ...(!moving && wholeSeriesOnly(confirmation.entry) ? [parent && !review ? 'Esta mudança fica só no Life. Vale para este evento ou para a série inteira.'
        : 'Esta mudança fica só no Life e, numa série do Google, vale para todos os eventos.'] : [])]}
    choice={confirmation} change={choice => setConfirmation({ ...confirmation, ...choice })}
    options={{ rangeFirst: !!review, shows: id => id === 'all' || !!(reached || parent) && !(review && id === 'this')
      && (id === 'this' && !!parent || !wholeSeriesOnly(confirmation.entry)) && (id !== 'following' || isOrganizer)
      // As in Google Agenda, one event does not have a repetition of its own.
      && !(confirmation.action === 'save' && id !== 'following' && changesRepeat()) }}
    firstDay={() => occurrenceDraft(original, reached, parent).startDay} countUntil={() => rangeCount(confirmation)} google={managed}
    confirm={() => void applyRecurring(confirmation)} close={() => setConfirmation(undefined)} />}
  </View>;
}
