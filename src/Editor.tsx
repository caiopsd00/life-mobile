import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, TextInput, View } from 'react-native';
import { AlarmControls, alarmDuration, alarmPauseSummary } from './AlarmSettings';
import { alarmGroupName, dismissWindow, setAlarmActive, withoutEventAlarm } from './alarmList';
import { GoogleGuestPicker, SyncedGoogleDetails } from './GoogleGuests';
import { EventColorField, RepeatField } from './EventPickers';
import { alarmPauseFor, defaultGuestPermissions, alarmTitle, attendanceFor, canCreateIn, changeEntryAlert, colorNames, colors, dayKey, defaultAlarmTitle, entryAlerts, eventAlarms, eventStatus, timelineTitleOptions, eventStatuses, frequencies, labels, maxNotificationAdvance,
  newEventAlarm, nextAlarmFiring, occurrenceStatusKey, repeats, nextAlarmTime, scheduleStandaloneAlarm, standaloneWeekdays, validateAlarmPause, validateEntry,
  type Attendance, type Calendar, type Entry, type EventAlarm, type EventStatus, withCountedUntil, type GoogleResponse, type GuestPermissions } from './model';
import { reviewedProposal, type ProposalEdit } from './chatgpt/actions';
import type { ReviewField } from './review';
import { calendarOrigin } from './CalendarList';
import { editImportedTiming } from './icalSchedule';
import { isWorkspaceAccount, preferredOutOfOfficeCalendar } from './googleCalendar/create';
import { maxRangeOccurrences, occurrenceDraft, rangeScope, recurringOccurrence, recurringRange, recurringScopes, type RecurringAction, type RecurringScope } from './recurringEvents';
import { guestEmails, isGuestEmail, rememberGuests, type ContactSuggestion } from './googleCalendar/people';
import { applyGoogleReminders, entryEditBlock } from './googleCalendar/projection';
import { editableGoogleFields, editReachesGoogle, googleAllDayOffsets, googleColorId, googleEventColors, googleGuestEmails, googleGuestPermissions, googleReminderLimit, localGoogleEventSettings, selfAttendee } from './googleCalendar/update';
import { loadGuestSuggestions } from './storage';
import { errorMessage } from './text';
import { pendingSnooze } from './alarms';
import { PostponeButton } from './PostponeAlarm';
import { useUnsavedChanges } from './editorBack';
import { useLocalQuery } from './useLocalQuery';
import { nextRingLabel, repeatLabel } from './alarmLabels';
import { Button, Card, Chip, ChoiceField, ConfirmDialog, DateField, DurationField, Field, FormActions, Icon, IconButton, ModalCard, RadioRow, Section, SettingsGroup, TimeField, Toggle, Txt, s, useTheme } from './ui';

const noGuests: ContactSuggestion[] = [];
const kinds = ['event', 'away'] as const;
const modalities: { id: Attendance; label: string }[] = [{ id: 'inPerson', label: 'Presencial' }, { id: 'online', label: 'Online' }];
const visibilities = [{ id: 'default', label: 'Padrão' }, { id: 'private', label: 'Privado' }, { id: 'public', label: 'Público' }] as const;
const responses = [{ id: 'accepted', label: 'Sim' }, { id: 'declined', label: 'Não' }, { id: 'tentative', label: 'Talvez' }] as const;
const statusOptions = (Object.keys(eventStatuses) as EventStatus[]).map(id => ({ id, label: eventStatuses[id] }));

export function Colors({ value, change, inheritLabel }: { value: string; change: (color: string) => void; inheritLabel?: string }) {
  const t = useTheme();
  return <View style={s.wrap}>
    {inheritLabel && <Chip text={inheritLabel} selected={!value} onPress={() => change('')} />}
    {colors.map((c, i) => <Pressable key={c} accessibilityRole="button" accessibilityState={{ selected: c === value }} accessibilityLabel={`Cor ${colorNames[i]}`}
      onPress={() => change(c)} style={{ width: 38, height: 38, borderRadius: 19, borderWidth: 3, borderColor: c === value ? t.text : t.alt, backgroundColor: c }} />)}
  </View>;
}

const saveError = (error: unknown) => errorMessage(error, 'Não foi possível salvar.');

function CalendarPicker({ calendars, selected, allowUnassigned, readOnly, change }: {
  calendars: Calendar[]; selected: string | null; allowUnassigned: boolean; readOnly: boolean; change: (id: string | null) => void;
}) {
  const t = useTheme();
  const calendar = calendars.find(c => c.id === selected);
  const name = calendar?.name ?? (allowUnassigned ? 'Sem agenda' : 'Selecionar agenda');
  const dot = (color: string) => <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: color }} />;
  if (readOnly) return <View style={s.row}>{dot(calendar?.color ?? t.muted)}<Txt>{name}</Txt></View>;
  const options = calendars.map(c => ({ id: c.id, label: c.name, leading: dot(c.color) }));
  if (allowUnassigned) options.push({ id: '', label: 'Sem agenda', leading: dot(t.muted) });
  return <ChoiceField label="Selecionar agenda" value={selected ?? ''} options={options} leading={dot(calendar?.color ?? t.muted)}
    change={id => change(id || null)} />;
}

type EntryEditorActions = {
  changeRecurring: (action: RecurringAction) => Promise<void>;
  save: (entry: Entry) => Promise<void>; publish: (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean) => Promise<void>; createMeet: (id: string) => Promise<void>;
  cancelPublish: (id: string) => Promise<void>; remove: (id: string, notify?: boolean) => Promise<void>;
  /** Moves a Google event, or a whole series, to another agenda of the same account. */
  moveCalendar: (id: string, calendarId: string, notify?: boolean) => Promise<void>;
};
type DraftReview = { apply: (edit: ProposalEdit) => void; series?: Entry; occurrenceOnly?: boolean; keepImportedRepeat?: boolean };

export function EntryEditor({ original, parent, occurrence, occurrenceStatus, calendars, revision, existing, timelineDefault, initialAlarmId, alarmDefaults, save, publish, createMeet, cancelPublish, remove, moveCalendar, changeRecurring, close: closeEditor, review, proposal }: {
  original: Entry; parent?: Entry; occurrence?: string; occurrenceStatus?: string; calendars: Calendar[]; revision: number; existing: boolean; timelineDefault?: boolean; initialAlarmId?: string;
  /** Starting settings for alarms added to a commitment. */
  alarmDefaults?: Partial<EventAlarm>;
  close: () => void;
  /** One step of a review: only the chosen fields show; `alarmId` narrows it to one alarm of the commitment. */
  review?: { fields: ReadonlySet<ReviewField>; alarmId?: string; skip: () => void };
} & (EntryEditorActions & { proposal?: never } | Partial<Record<keyof EntryEditorActions, never>> & { proposal: DraftReview })) {
  const t = useTheme();
  const managed = !!(original.googleSource || original.googlePending);
  const series = proposal?.series ?? parent ?? original;
  // A commitment kept only in the Life inside a Google agenda (saved before sending was possible) goes to Google whole.
  const strandedInGoogle = !proposal && !!existing && !(original.googleSource || original.googlePending) && original.kind !== 'alarm'
    && !!calendars.find(c => c.id === original.calendarId)?.googleSource;
  // A Google series asks the same question Google Agenda asks: this event, this and following, or all events.
  const scoped = !proposal && existing && (!managed || !!series.googleSource && !!calendars.find(c => c.id === series.calendarId)?.googleWritable && !original.googlePending) && !strandedInGoogle
    && !series.googlePending && series.kind !== 'alarm' && repeats(series);
  const selected = useMemo(() => scoped && !parent ? recurringOccurrence(original, occurrence, occurrenceStatus) : undefined,
    [scoped, parent, original, occurrence, occurrenceStatus]);
  const statusKey = occurrenceStatus ?? (selected && occurrenceStatusKey(selected));
  const [initial, setInitial] = useState(() => {
    const entry = occurrenceDraft(original, selected, parent);
    return entry.kind === 'alarm' && entry.title === defaultAlarmTitle ? { ...entry, title: '' } : entry;
  });
  const [edited, set] = useState(initial);
  // The occurrence can arrive after the first render, while the record is still loading: the draft then moves to its
  // date, unless the user already changed the dates.
  const openedOccurrence = useRef(!!selected);
  useEffect(() => {
    if (openedOccurrence.current || !selected) return;
    openedOccurrence.current = true;
    const { startDay, endDay, startTime, endTime } = occurrenceDraft(original, selected, parent);
    const dates = { startDay, endDay, startTime, endTime };
    const untouched = (entry: Entry) => entry.startDay === original.startDay && entry.endDay === original.endDay
      && entry.startTime === original.startTime && entry.endTime === original.endTime;
    setInitial(entry => ({ ...entry, ...dates }));
    set(entry => untouched(entry) ? { ...entry, ...dates } : entry);
  }, [selected, original, parent]); const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [expandedAlarm, setExpandedAlarm] = useState<string | null>(() => initialAlarmId ?? eventAlarms(original)[0].id);
  const [addMeet, setAddMeet] = useState(false);
  const [guestQuery, setGuestQuery] = useState('');
  const [prompt, setPrompt] = useState<'interrupt' | 'delete' | 'undo'>();
  const [alarmRemoval, setAlarmRemoval] = useState<{ untilDay?: string }>();
  // Google Agenda's question before a change reaches the guests: send them an e-mail or not.
  const [notifyPrompt, setNotifyPrompt] = useState<{ action: 'save' | 'delete'; run: (notify: boolean) => void; occurrences?: number }>();
  const [notificationsTouched, setNotificationsTouched] = useState(false);
  const [inviteConfirmation, setInviteConfirmation] = useState<{ entry: Entry; sender: string; calendar: string; emails: string[] }>();
  const [keepImportedRepeat, setKeepImportedRepeat] = useState(proposal?.keepImportedRepeat ?? !!series.icalSeries);
  const [confirmation, setConfirmation] = useState<{ action: 'save' | 'delete'; scope: RecurringScope; entry?: Entry; untilDay?: string }>();
  const { leave: close, dialog: discardDialog } = useUnsavedChanges({ saving: busy, close: closeEditor,
    what: original.kind === 'alarm' ? 'despertador' : 'compromisso',
    changed: () => JSON.stringify(edited) !== JSON.stringify(initial) || !!guestQuery.trim() });
  const newOutOfOffice = !proposal && !existing && edited.kind === 'away';
  const outOfOfficeCalendar = edited.kind === 'away' ? preferredOutOfOfficeCalendar(calendars) : undefined;
  // A Google event in an agenda the Life can write to: everything editable here also changes in Google.
  const googleWrite = !!original.googleSource && !!calendars.find(c => c.id === original.calendarId)?.googleWritable;
  const homeCalendar = calendars.find(c => c.id === original.calendarId);
  // As in Google Agenda, a guest without permission to modify, or a locked event, keeps title, dates and the rest.
  const editBlock = googleWrite ? entryEditBlock(original, homeCalendar) : undefined;
  // Events of agendas the Life cannot write to, and those Google keeps from the user, keep Google's fields locked;
  // a creation on its way takes the edits.
  const fieldsLocked = !!original.googleSource && (!googleWrite || !!editBlock);
  const sender = homeCalendar?.googleWriteAccount?.toLowerCase();
  const organizer = original.googleDetails?.organizer?.email?.toLowerCase();
  // Google lets only the organizer change guests and the agenda; a guest answers the invitation.
  const isOrganizer = !organizer || organizer === sender;
  // The agenda of a Google event changes, as in Google Agenda, to another agenda of the same account; a series moves whole.
  const canMove = googleWrite && isOrganizer && !original.googlePending && original.kind === 'event' && !original.icalParentId && !proposal;
  const managedDraft = { ...original, ...localGoogleEventSettings(edited), ...(fieldsLocked ? {} : editableGoogleFields(edited)),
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
  const guestsEditable = googleWrite && draft.kind === 'event' && !original.googleDetails?.attendeesOmitted && isOrganizer;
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
    .filter(email => email.toLowerCase() !== sender) : [];
  // What the editor showed before any change, to tell whether a save reaches Google.
  const [baseline] = useState(() => {
    const shown = { ...original, ...localGoogleEventSettings(initial), ...(fieldsLocked ? {} : editableGoogleFields(initial)) };
    return shown.googleDetails && !shown.googleAlertOverride ? applyGoogleReminders(shown, shown.googleDetails) : shown;
  });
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
    ({ ...current, guestContacts: rememberGuests(managed ? current.googleGuests ?? '' : current.guests, current.guestContacts, contacts) })), [managed]);
  const alerts = entryAlerts(draft, calendar);
  const wakes = isAlarm ? draft.enabled : alerts.alarm;
  const notifies = alerts.notification;
  const alarmCards = wakes ? eventAlarms(draft) : [];
  const reviewed = oneAlarm ? eventAlarms(draft).find(alarm => alarm.id === review?.alarmId) : undefined;
  const timelineTitles = timelineTitleOptions(draft).map(({ id, label }) => ({ id, label }));
  const notificationOffsets = draft.offsets.length ? draft.offsets : [0];
  const orderedNotificationOffsets = [...new Set(notificationOffsets)].sort((a, b) => a - b);
  const alarmNow = DateTime.local();
  // Until edited, a snoozed alarm says when it rings again.
  const savedAlarm = isAlarm && existing && !proposal && edited === initial;
  const snooze = savedAlarm ? pendingSnooze(original.id) : undefined;
  const [, refreshRing] = useState(0);
  const upcomingRing = snooze?.at ?? (savedAlarm && original.enabled ? nextAlarmFiring(original, alarmNow)?.at : undefined);
  // What the alarm will do once saved: saving switches it on and moves a past one-time alarm forward.
  const nextRing = isAlarm ? (nextAlarmFiring({ ...draft, enabled: true }, alarmNow)
    ?? nextAlarmFiring(scheduleStandaloneAlarm({ ...draft, enabled: true }, alarmNow), alarmNow))?.at : undefined;
  const attendance = attendanceFor(draft);
  const awayForGoogle = draft.kind === 'away' && (newOutOfOffice || strandedInGoogle) && !!calendar?.googleSource;
  const canPublish = !proposal && (!existing || strandedInGoogle) && (draft.kind === 'event' && !!calendar?.googleWritable ||
    awayForGoogle && !!calendar?.googlePrimaryWritable && isWorkspaceAccount(calendar?.googlePrimaryAccount));
  // Google only takes an out-of-office block in a work account's main agenda, created by that account itself.
  const awayBlocked = awayForGoogle && !canPublish ? !calendar?.googlePrimaryAccount
    ? 'O Google só aceita Fora do escritório na agenda principal da conta de trabalho. Em Agendas, marque essa agenda como “Afetada pelo Fora do escritório”.'
    : !isWorkspaceAccount(calendar.googlePrimaryAccount)
      ? `O Fora do escritório do Google só existe em contas de trabalho, e esta agenda é de ${calendar.googlePrimaryAccount}.`
      : `O Google só aceita o Fora do escritório criado pela própria conta ${calendar.googlePrimaryAccount}. Em Agendas → Google Agenda, conecte essa conta e autorize o envio por ela.`
    : undefined;
  const canPublishMeet = canPublish && draft.kind === 'event' && !!calendar?.googleMeetSupported;
  // Notifications and color that end up in Google: a synced event, a creation on its way or a new event for Google.
  const googleBound = googleWrite || !!original.googlePending || canPublish;
  // Google's e-mail reminders share Google's limit with the screen notifications.
  const emailsShown = googleBound && draft.kind !== 'away';
  const notificationLimit = googleBound ? googleReminderLimit - emailList.length : 6;
  const setEmails = (minutes: number[]) => update('emailReminders', [...new Set(minutes)]);
  // Answering an invitation saves at once, as in Google Agenda; a series asks which events the answer is for.
  const answer = (status: GoogleResponse) => void submit({ ...draft, googleResponse: { status, comment: response?.comment, email: self?.email } });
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
  const changeAllDay = (allDay: boolean) => set(d => ({ ...d, allDay,
    // Google counts all-day notifications back from midnight; a later time moves to the day before, as in Google Agenda.
    ...(allDay && googleBound && entryAlerts(d, calendar).notification ? { offsets: googleAllDayOffsets({ ...d, allDay }) } : {}) }));
  const changeColor = (color: string) => set(d => googleWrite ? { ...d, color, googleColorChoice: color ? googleColorId(color) : null } : { ...d, color });
  const editAlarm = (alarm: EventAlarm, clearSkippedDay?: boolean) => set(d => {
    if (d.kind === 'alarm') {
      const { id: _id, text: _text, ...settings } = alarm;
      return { ...d, ...settings, ...(clearSkippedDay ? { skipDay: '' } : {}) };
    }
    return { ...d, alarms: eventAlarms(d).map(item => item.id === alarm.id ? alarm : item) };
  });
  const addAlarm = () => {
    const alarm = newEventAlarm(randomUUID(), alarmDefaults);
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
  const startDate = (startDay: string) => set(d => {
    const days = Math.round(DateTime.fromISO(d.endDay, { zone: 'UTC' }).diff(DateTime.fromISO(d.startDay, { zone: 'UTC' }), 'days').days);
    return { ...d, startDay, endDay: dayKey(DateTime.fromISO(startDay, { zone: 'UTC' }).plus({ days: Math.max(0, days) })) };
  });
  const startTime = (v: string) => set(d => {
    const previousStart = DateTime.fromISO(`${d.startDay}T${d.startTime}`, { zone: d.zone });
    const previousEnd = DateTime.fromISO(`${d.endDay}T${d.endTime}`, { zone: d.zone });
    // Moving the start keeps the event's length, as calendar apps do.
    const duration = +previousEnd > +previousStart ? +previousEnd - +previousStart : 3_600_000;
    const proposed = DateTime.fromISO(`${d.startDay}T${v}`, { zone: d.zone }).plus({ milliseconds: duration });
    return { ...d, startTime: v, ...(isAlarm ? {} : { endDay: dayKey(proposed), endTime: proposed.toFormat('HH:mm') }) };
  });
  const sameRule = keepImportedRepeat === !!series.icalSeries;
  const submit = async (entry = draft, send = false, invite?: { sender?: string; quiet?: boolean }) => {
    if (review && !guestQuery.trim() && sameRule && JSON.stringify(edited) === JSON.stringify(initial)) { review.skip(); return; }
    const pendingGuests = (!managed || guestsEditable) && entry.kind === 'event' ? guestEmails(guestQuery) : [];
    if (pendingGuests.some(email => !isGuestEmail(email))) { setError('Informe um e-mail válido ou selecione um contato.'); return; }
    const guests = !managed && pendingGuests.length ? guestEmails([entry.guests, ...pendingGuests].join(',')).join(', ') : entry.guests;
    const googleGuests = managed && pendingGuests.length
      ? guestEmails([entry.googleGuests ?? googleGuestsBefore, ...pendingGuests].join(',')).join(', ') : entry.googleGuests;
    if (googleGuests !== undefined && guestEmails(googleGuests).some(email => !isGuestEmail(email))) { setError('Confira os e-mails dos participantes.'); return; }
    const guestContacts = !managed && entry.kind === 'event' && (entry.guestContacts || pendingGuests.length)
      ? rememberGuests(guests, entry.guestContacts, localGuestSuggestions ?? noGuests) : entry.guestContacts;
    const title = entry.title.trim() || (entry.kind === 'alarm' ? defaultAlarmTitle : '');
    // Saving an alarm switches it on, as clock apps do; the list's switch turns it off. A review keeps it as it was.
    const timed = { ...entry, guests, guestContacts, title, zone: entry.zone.trim(), ...(googleGuests !== undefined ? { googleGuests } : {}),
      ...(entry.alarmGroup !== undefined && { alarmGroup: alarmGroupName(entry.alarmGroup) }),
      ...(entry.alarms && { alarms: entry.alarms.map(alarm => alarm.alarmGroup === undefined ? alarm
        : { ...alarm, alarmGroup: alarmGroupName(alarm.alarmGroup) }) }),
      ...(isAlarm ? { endDay: entry.startDay, alarmTime: entry.startTime, allDay: false, ...(proposal || review ? {} : { enabled: true }) } : {}) };
    const passed = timed.frequency === 'none' && +DateTime.fromISO(`${timed.startDay}T${timed.startTime}`, { zone: timed.zone }) <= Date.now();
    const reschedule = !proposal && isAlarm && (!existing || passed || timed.startTime !== original.startTime || timed.frequency !== original.frequency
      || timed.weekdays.join(',') !== original.weekdays.join(','));
    const normalized = withCountedUntil(reschedule ? scheduleStandaloneAlarm(timed) : timed);
    const invalid = validateEntry(scoped || proposal?.occurrenceOnly ? { ...normalized, until: '' } : normalized);
    const unassigned = existing && original.calendarId === null && normalized.calendarId === null;
    if (invalid || (!isAlarm && !calendar && !unassigned)) { setError(invalid || 'Selecione uma agenda.'); return; }
    if (awayBlocked) { setError(awayBlocked); return; }
    if (proposal) {
      try {
        const entry = reviewedProposal(original, { entry: normalized, keepImportedRepeat });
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
    if (scoped) {
      setError(undefined);
      if (review && !pendingGuests.length && statusOnly()) {
        // A status belongs to this occurrence alone: there is no reach to choose.
        void applyRecurring({ action: 'save', scope: parent ? 'this' : 'all', entry: normalized });
        return;
      }
      setConfirmation({ action: 'save', scope: !(selected || parent) || moving ? 'all' : review ? reviewScope(normalized) : 'this', entry: normalized });
      return;
    }
    const adjusted = original.icalSeries && !keepImportedRepeat ? { ...normalized, icalSchedule: undefined, icalSeries: undefined } :
      !fieldsLocked ? editImportedTiming(original, normalized) : normalized;
    if (!review && normalized.googleNotify === undefined && asksNotify(adjusted)) {
      setError(undefined);
      setNotifyPrompt({ action: 'save', run: notify => void submit({ ...entry, googleNotify: notify }) });
      return;
    }
    setBusy(true); setError(undefined);
    try {
      // A new agenda first: the other changes then go to the event where it now is.
      if (moving && adjusted.calendarId) await moveCalendar?.(original.id, adjusted.calendarId, !!adjusted.googleNotify);
      await (send ? publish?.(adjusted, canPublishMeet && addMeet, !!invite?.sender || !!invite?.quiet, invite?.sender, invite?.quiet) : save?.(adjusted)); close();
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  const statusOnly = () => {
    const rest = (entry: Entry) => JSON.stringify({ ...entry, status: undefined, occurrenceStatuses: undefined });
    return sameRule && rest(edited) === rest(initial);
  };
  /** In a Google series, what exists only in the Life (alarms, Timeline, status) changes the whole series. */
  const wholeSeriesOnly = (entry?: Entry) => {
    if (!entry || !series.googleSource) return false;
    try { return !editReachesGoogle(baseline, entry, true); } catch { return false; }
  };
  const reviewScope = (entry?: Entry): RecurringScope => wholeSeriesOnly(entry) || !isOrganizer || !(selected || parent) ? 'all' : 'following';
  const applyRecurring = async (choice = confirmation, notify?: boolean) => {
    if (!choice) return;
    const { scope, entry, action } = choice;
    setConfirmation(undefined); setError(undefined);
    const movingSeries = !!entry && entry.calendarId !== original.calendarId;
    if (movingSeries && scope !== 'all') { setError('A agenda muda para a série inteira. Escolha Todos os eventos.'); return; }
    if (scope === 'until' && !rangeCount(choice)) { setError('Nenhuma ocorrência da série neste período.'); return; }
    if (scope === 'until' && entry && changesRepeat()) { setError('A repetição não muda só até uma data. Escolha Este e os eventos seguintes ou Todos os eventos.'); return; }
    const asks = !review && (action === 'delete' ? notifyAudience(draft).length > 0 : !!entry && asksNotify(entry));
    if (asks && notify === undefined) {
      setNotifyPrompt({ action, run: value => void applyRecurring(choice, value), occurrences: scope === 'until' ? rangeCount(choice) : undefined });
      return;
    }
    setBusy(true);
    try {
      const destination = movingSeries ? calendars.find(c => c.id === entry.calendarId)?.googleSource : undefined;
      if (movingSeries && entry.calendarId) await moveCalendar?.(series.id, entry.calendarId, !!notify);
      // After the move the series lives in the new agenda, as the Life now stores it.
      const moved = (item: Entry) => movingSeries ? { ...item, calendarId: entry.calendarId, googleSource: destination } : item;
      await changeRecurring?.({ series: moved(series), original: moved(original), occurrence: selected, scope, keepImportedRepeat,
        edited: entry && notify !== undefined ? { ...entry, googleNotify: notify } : entry,
        newId: entry && scope !== 'all' ? randomUUID() : undefined, ...(action === 'delete' && notify ? { notify } : {}),
        ...(scope === 'until' ? { untilDay: choice.untilDay } : {}) });
      close();
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  // How many occurrences the series draws through the chosen day; exceptions already kept apart come on top.
  const rangeCount = (choice: NonNullable<typeof confirmation>) => {
    try { return recurringRange({ series, original, occurrence: selected, scope: 'until', untilDay: choice.untilDay }, []).length; }
    catch { return 0; }
  };
  const changesRepeat = () => !sameRule || (['frequency', 'interval', 'weekdays', 'until', 'count', 'monthlyWeek'] as const).some(key => JSON.stringify(edited[key]) !== JSON.stringify(initial[key]));
  /** The commitment without the alarm under review. */
  const alarmRemoved = () => {
    const entry = managed ? baseline : initial;
    return { ...entry, ...withoutEventAlarm(entry, review!.alarmId!, calendar) };
  };
  const deleteRecord = () => {
    setError(undefined);
    if (scoped) {
      const entry = oneAlarm ? alarmRemoved() : undefined;
      setConfirmation({ action: 'delete', scope: review ? reviewScope(entry) : selected || parent ? 'this' : 'all', entry });
      return;
    }
    if (review && isAlarm && repeats(original)) { setAlarmRemoval({}); return; }
    // As in Google Agenda, deleting an event with guests asks only whether to e-mail them.
    if (!review && notifyAudience(draft).length) {
      setNotifyPrompt({ action: 'delete', run: notify => {
        setBusy(true); setError(undefined);
        void remove?.(draft.id, notify).then(close, failure => { setError(saveError(failure)); setBusy(false); });
      } });
      return;
    }
    setPrompt('delete');
  };
  const secondaryAction = draft.googlePending ? <Button title="Interromper envio" variant="secondary" disabled={busy} onPress={() => setPrompt('interrupt')} />
    : existing && (!managed || googleWrite) ? <Button variant="danger" title="Excluir" disabled={busy} onPress={deleteRecord} /> : null;

  return <View style={s.screen}><ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    {review && !(isEvent && fieldsLocked) ? null : draft.googlePending ? <Section title="Envio ao Google pendente">
      <Txt muted size={13}>{draft.googlePending.problem || 'O compromisso já está no Life e será enviado quando houver conexão e permissão.'}</Txt>
    </Section> : managed && <Txt size={13} muted>{editBlock ?? (googleWrite
      ? 'Evento do Google Agenda. O que você muda aqui também muda no Google Agenda.'
      : 'Evento de uma agenda Google que não recebe alterações do Life. O que você muda aqui fica só no Life.')}</Txt>}
    {draft.googlePush && !review && <Card>
      <Txt size={13} muted>{draft.googlePush.problem || 'Alterações aguardando envio ao Google Agenda.'}</Txt>
      <Button title="Desfazer mudança pendente" icon="arrow-undo-outline" variant="secondary" disabled={busy} onPress={() => setPrompt('undo')} />
    </Card>}
    {!isAlarm && !managed && !proposal && !review && <View style={s.wrap}>{kinds.map(kind => <Chip key={kind} text={labels[kind]} selected={kind === draft.kind}
      onPress={() => changeKind(kind)} />)}</View>}
    {shows('enabled') && review?.alarmId && <Card>
      <Toggle label="Ligado" value={isAlarm ? draft.enabled : reviewed?.alarmEnabled !== false}
        onChange={active => set(d => setAlarmActive(d, reviewed ?? eventAlarms(d)[0], active))} />
    </Card>}
    {isEvent && shows('title') && <Field label="Título" placeholder="Adicionar título" value={draft.title} editable={!fieldsLocked} onChangeText={v => update('title', v)} maxLength={140} />}
    {isEvent && shows('calendar') && <Section title="Agenda">
      <CalendarPicker calendars={pickerCalendars} selected={draft.calendarId} allowUnassigned={existing && original.calendarId === null}
        readOnly={managed && !canMove || outOfOfficeFixed} change={id => update('calendarId', id)} />
      {canMove && pickerCalendars.length > 1 && <Txt size={12} muted>{series.icalSeries || repeats(series)
        ? 'Mudar a agenda move a série inteira no Google Agenda, para outra agenda da mesma conta.'
        : 'Mudar a agenda move o evento no Google Agenda, para outra agenda da mesma conta.'}</Txt>}
      {outOfOfficeFixed && <Txt size={12} muted>Agenda escolhida para o Fora do escritório em Agendas.</Txt>}
      {awayBlocked && <Txt size={12} color={t.danger}>{awayBlocked}</Txt>}
      {strandedInGoogle && <Txt size={12} muted>{canPublish ? 'Este compromisso está só no Life, dentro de uma agenda do Google. Salvar envia ao Google Agenda.'
        : 'Este compromisso está só no Life, dentro de uma agenda do Google.'}</Txt>}
      {!managed && !pickerCalendars.length && <Txt size={12} muted>Nenhuma agenda recebe compromissos. Autorize o envio em Agendas → Google Agenda ou crie uma agenda local.</Txt>}
      {canPublish && <View style={[s.row, { gap: 6 }]}><Icon name="cloud-upload-outline" size={15} color={t.muted} />
        <View style={{ flex: 1 }}><Txt size={12} muted>Ao salvar, o compromisso vai direto para o Google Agenda.</Txt></View></View>}
      {newOutOfOffice && <Toggle label="Recusar apenas novos convites em conflito" value={draft.awayDeclineNew !== false}
        hint={canPublish ? 'Vale após o envio ao Google. As reuniões já marcadas são preservadas.'
          : 'Conecte a conta de trabalho e autorize o envio pela agenda principal.'}
        onChange={v => update('awayDeclineNew', v)} />}
    </Section>}
    {isEvent && shows('status') && <Section title={statusKey ? 'Status desta ocorrência' : 'Status'}>
      <ChoiceField label="Status" icon="flag-outline" value={eventStatus(draft, statusKey)} options={statusOptions}
        change={status => set(current => statusKey
          ? { ...current, occurrenceStatuses: { ...current.occurrenceStatuses, [statusKey]: status } }
          : { ...current, status })} />
    </Section>}
    {oneAlarm || !shows('schedule') ? null : isAlarm ? <>
      <TimeField hero label="Horário do despertador" value={draft.startTime} change={startTime} />
      {proposal && <View style={s.row}><DateField label="Data inicial" value={draft.startDay} change={startDate} /></View>}
    </> : <Section title="Data e horário">
      {fieldsLocked ? <Txt>{draft.startDay}{draft.allDay ? ' · Dia inteiro' : ` · ${draft.startTime}–${draft.endTime}`}</Txt>
      : <><Toggle label="Dia inteiro" value={draft.allDay} onChange={changeAllDay} />
        <View style={s.row}><DateField label="Início" value={draft.startDay} change={startDate} />{!draft.allDay && <TimeField label="Hora inicial" value={draft.startTime} change={startTime} />}</View>
        <View style={s.row}><DateField label={draft.allDay ? 'Último dia' : 'Término'} value={draft.endDay} change={v => update('endDay', v)} />{!draft.allDay && <TimeField label="Hora final" value={draft.endTime} change={v => update('endTime', v)} />}</View>
        {googleWrite && draft.icalSeries && <Txt muted size={12}>Em séries do Google, a data e o horário mudam em todas as ocorrências.</Txt>}</>}
    </Section>}
    {oneAlarm || !shows('repeat') ? null : isAlarm ? <>
      <WeekdayCircles selected={standaloneWeekdays(draft)} toggle={toggleWeekday} />
      {!review && <View style={[s.between, { paddingHorizontal: 4 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt bold>Próximo alarme</Txt>
          <Txt muted size={13}>{snooze ? `${snooze.postponedFrom ? 'Adiado' : 'Em soneca'} · ${nextRingLabel(DateTime.fromMillis(snooze.at), DateTime.local())}`
            : nextRing ? nextRingLabel(DateTime.fromMillis(nextRing), DateTime.local()) : 'Sem disparo previsto'}</Txt>
          {upcomingRing !== undefined && (snooze || upcomingRing - +alarmNow <= dismissWindow) &&
            <PostponeButton title={alarmTitle(original, eventAlarms(original)[0])} source={original.id} at={upcomingRing} snoozed={!!snooze && !snooze.postponedFrom} postponedFrom={snooze?.postponedFrom}
              done={() => refreshRing(value => value + 1)} />}
        </View>
        <Txt muted size={13}>{repeatLabel(draft)}</Txt>
      </View>}
    </> : !proposal?.occurrenceOnly && <Section title="Repetição">
      {fieldsLocked || draft.icalParentId ? <Txt muted>{draft.icalParentId ? 'Ocorrência de uma série do Google Agenda'
        : draft.icalSeries ? 'Série do Google Agenda' : frequencies[draft.frequency]}</Txt> :
        <RepeatField entry={draft} imported={series.icalSeries ? (keepImportedRepeat ? 'selected' : 'available') : false} change={values => {
          setKeepImportedRepeat(values === 'imported');
          set(d => ({ ...d, ...(values === 'imported' ? { frequency: series.frequency, interval: series.interval, weekdays: series.weekdays, until: series.until,
            count: series.count, monthlyWeek: series.monthlyWeek } : values) }));
        }} />}
      {!managed && series.icalSeries && !keepImportedRepeat && <Txt muted size={12}>A nova regra substitui a repetição importada. As ocorrências já alteradas ficam como compromissos avulsos.</Txt>}
      {googleWrite && series.icalSeries && !keepImportedRepeat && <Txt muted size={12}>A nova regra substitui a repetição da série no Google Agenda.</Txt>}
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
    {isEvent && shows('alarm') && wakes && <>
      {alarmCards.map((alarm, index) => {
        const open = expandedAlarm === alarm.id;
        const next = open ? undefined : nextAlarmTime(draft, alarmNow, undefined, alarm);
        const pause = open ? undefined : alarmPauseSummary(alarmPauseFor(alarm), draft.zone, alarmNow);
        const title = alarmTitle(draft, alarm) || `Despertador ${index + 1}`;
        return <Card key={alarm.id}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setExpandedAlarm(open ? null : alarm.id)}
            style={[s.between, { minHeight: 44 }]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Txt bold>{title}</Txt>
              {!open && <Txt muted size={13}>{alarmDuration(alarm.alarmOffset ?? 0)} antes · {next === undefined ? 'Sem disparo previsto' :
                DateTime.fromMillis(next).toFormat("dd/MM 'às' HH:mm")}</Txt>}
              {pause && pause !== 'Sem pausa' && <Txt muted size={12}>{pause}</Txt>}
            </View>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
          </Pressable>
          {open && <>
            <AlarmControls entry={draft} alarm={alarm} change={editAlarm} />
            {alarmCards.length > 1 && <Button title="Remover despertador" variant="danger"
              onPress={() => set(d => ({ ...d, alarms: eventAlarms(d).filter(item => item.id !== alarm.id) }))} />}
          </>}
        </Card>;
      })}
      <Button title="Adicionar despertador" icon="add" variant="secondary" onPress={addAlarm} />
    </>}
    {isEvent && shows('notification') && <Card>
      <Toggle label="Notificar" value={notifies} onChange={v => toggleAlert('notification', v)} />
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
        {orderedNotificationOffsets.map((offset, index) => <View key={offset} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={s.screen}><DurationField label={orderedNotificationOffsets.length > 1 ? `Antecedência ${index + 1}` : 'Antecedência da notificação'}
            value={offset} max={maxNotificationAdvance} withDays change={minutes => update('offsets', [...new Set(notificationOffsets.map(n => n === offset ? minutes : n))])} /></View>
          {orderedNotificationOffsets.length > 1 && <IconButton icon="trash-outline" label={`Remover notificação ${index + 1}`}
            onPress={() => update('offsets', notificationOffsets.filter(n => n !== offset))} />}
        </View>)}
        {orderedNotificationOffsets.length < notificationLimit && <DurationField label="Nova antecedência" displayText="Adicionar outra notificação"
          value={0} max={maxNotificationAdvance} withDays change={minutes => update('offsets', [...new Set([...notificationOffsets, minutes])])} />}
      </>}
      {emailsShown && <>
        <Txt size={13} bold>Avisos por e-mail</Txt>
        {emailList.map((minutes, index) => <View key={minutes} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={s.screen}><DurationField label={`E-mail ${index + 1}`} value={minutes} max={maxNotificationAdvance} withDays
            change={next => setEmails(emailList.map(item => item === minutes ? next : item))} /></View>
          <IconButton icon="trash-outline" label={`Remover aviso por e-mail ${index + 1}`} onPress={() => setEmails(emailList.filter(item => item !== minutes))} />
        </View>)}
        {(notifies ? orderedNotificationOffsets.length : 0) + emailList.length < googleReminderLimit && <DurationField label="Novo aviso por e-mail"
          displayText="Adicionar aviso por e-mail" value={draft.allDay ? 1440 : 30} max={maxNotificationAdvance} withDays change={minutes => setEmails([...emailList, minutes])} />}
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
      <Button title="Salvar" icon="checkmark" busy={busy} style={{ flexGrow: 1 }} onPress={() => void submit()} />
    </View> : <>
      <View style={s.wrap}>
        {secondaryAction}
        <Button title={fieldsLocked ? 'Salvar preferências' : 'Salvar'} icon={canPublish ? 'cloud-upload-outline' : 'checkmark'} busy={busy}
          style={{ flexGrow: 1 }} onPress={() => void submit(draft, canPublish)} />
      </View>
    </>}
  </FormActions>
  {discardDialog}
  {prompt === 'interrupt' && <ConfirmDialog title="Interromper envio?" confirmLabel="Interromper" cancelLabel="Voltar" icon="cloud-offline-outline"
    description={draft.googlePending?.attempted ? 'O compromisso fica no Life. Se uma tentativa anterior já chegou ao Google, o evento também fica lá.' : 'O compromisso fica apenas no Life.'}
    close={() => setPrompt(undefined)} confirm={() => {
      setBusy(true); setError(undefined);
      void cancelPublish?.(draft.id).then(close, failure => { setError(saveError(failure)); setBusy(false); });
    }} />}
  {prompt === 'delete' && <ConfirmDialog title={oneAlarm ? 'Excluir este despertador?' : 'Excluir este registro?'} description={oneAlarm
    ? 'O compromisso continua na agenda, sem este despertador.' : managed
    ? `O evento também será excluído do Google Agenda${review && notifyAudience(draft).length ? ', sem e-mail aos participantes' : ''}. É preciso estar com internet.`
    : 'A exclusão cancela os alertas futuros desse registro.'}
    confirmLabel="Excluir" danger icon="trash-outline" close={() => setPrompt(undefined)} confirm={() => {
      setBusy(true); setError(undefined);
      void (oneAlarm ? save?.(alarmRemoved()) : remove?.(draft.id))?.then(close, failure => { setError(saveError(failure)); setBusy(false); });
    }} />}
  {prompt === 'undo' && <ConfirmDialog title="Desfazer a mudança pendente?" confirmLabel="Desfazer" cancelLabel="Voltar" icon="arrow-undo-outline"
    description="O evento volta a mostrar as notificações e a cor que estão no Google Agenda." close={() => setPrompt(undefined)} confirm={() => {
      setBusy(true); setError(undefined);
      void cancelPublish?.(draft.id).then(close, failure => { setError(saveError(failure)); setBusy(false); });
    }} />}
  {inviteConfirmation && <ModalCard title="Enviar convites pelo Google Agenda?" icon="send-outline" close={() => setInviteConfirmation(undefined)}>
    <Txt size={13} muted>Agenda · {inviteConfirmation.calendar}</Txt>
    <Txt size={13} muted>Conta de envio · {inviteConfirmation.sender}</Txt>
    <ScrollView style={{ maxHeight: 150 }} contentContainerStyle={{ gap: 4 }}>
      {inviteConfirmation.emails.map(email => <Txt key={email} size={14}>{email}</Txt>)}
    </ScrollView>
    <Button title="Enviar convites" icon="send-outline" onPress={() => {
      setInviteConfirmation(undefined);
      void submit(inviteConfirmation.entry, true, { sender: inviteConfirmation.sender });
    }} />
    <Button title="Adicionar sem enviar e-mail" variant="secondary" onPress={() => {
      setInviteConfirmation(undefined);
      void submit(inviteConfirmation.entry, true, { quiet: true });
    }} />
    <Button title="Cancelar" variant="secondary" onPress={() => setInviteConfirmation(undefined)} />
  </ModalCard>}
  {notifyPrompt && <ModalCard title={notifyPrompt.action === 'save' ? 'Enviar e-mail aos participantes?' : 'Enviar e-mail de cancelamento?'}
    icon="mail-outline" close={() => setNotifyPrompt(undefined)}>
    <Txt size={13} muted>{notifyPrompt.action === 'save'
      ? 'O Google Agenda pode avisar os participantes sobre esta alteração.'
      : 'O evento será excluído do Google Agenda. É preciso estar com internet.'}</Txt>
    {!!notifyPrompt.occurrences && notifyPrompt.occurrences > 1 && <Txt size={13} muted>
      {`Como cada ocorrência muda à parte no Google, cada participante recebe um e-mail por ocorrência: ${notifyPrompt.occurrences} e-mails.`}</Txt>}
    <ScrollView style={{ maxHeight: 150 }} contentContainerStyle={{ gap: 4 }}>
      {notifyAudience(draft).map(email => <Txt key={email} size={14}>{email}</Txt>)}
    </ScrollView>
    {([[true, notifyPrompt.action === 'save' ? 'Enviar' : 'Excluir e enviar e-mail'], [false, notifyPrompt.action === 'save' ? 'Não enviar' : 'Excluir sem enviar']] as const)
      .map(([notify, title]) => <Button key={title} title={title} variant={notify ? notifyPrompt.action === 'save' ? 'primary' : 'danger' : 'secondary'}
        icon={notify ? 'send-outline' : undefined} onPress={() => { const { run } = notifyPrompt; setNotifyPrompt(undefined); run(notify); }} />)}
    <Button title="Voltar" variant="secondary" onPress={() => setNotifyPrompt(undefined)} />
  </ModalCard>}
  {alarmRemoval && <ModalCard title="Excluir despertador recorrente" icon="repeat-outline" close={() => setAlarmRemoval(undefined)}>
    <View accessibilityRole="radiogroup">
      <RadioRow label="Até uma data" selected={alarmRemoval.untilDay !== undefined}
        choose={() => setAlarmRemoval({ untilDay: alarmRemoval.untilDay ?? dayKey(DateTime.local().setZone(original.zone)) })} />
      <RadioRow label="Daqui em diante" selected={alarmRemoval.untilDay === undefined} choose={() => setAlarmRemoval({})} />
    </View>
    {alarmRemoval.untilDay !== undefined && <>
      <View style={s.row}><DateField label="Até o dia" value={alarmRemoval.untilDay} change={untilDay => setAlarmRemoval({ untilDay })} /></View>
      <Txt size={12} muted>O despertador fica pausado e volta a tocar depois desse dia.</Txt>
    </>}
    <View style={s.wrap}>
      <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={() => setAlarmRemoval(undefined)} />
      <Button title={alarmRemoval.untilDay === undefined ? 'Excluir' : 'Pausar'} variant="danger" style={{ flex: 1 }} onPress={() => {
        const { untilDay } = alarmRemoval;
        const alarmPause = { startDay: dayKey(DateTime.local().setZone(original.zone)), endDay: untilDay };
        const invalid = untilDay === undefined ? undefined : validateAlarmPause(alarmPause);
        setAlarmRemoval(undefined);
        if (invalid) { setError(invalid); return; }
        setBusy(true); setError(undefined);
        void (untilDay === undefined ? remove?.(draft.id) : save?.({ ...original, alarmPause, skipDay: '' }))
          ?.then(close, failure => { setError(saveError(failure)); setBusy(false); });
      }} />
    </View>
  </ModalCard>}
  {confirmation && <ModalCard title={`${confirmation.action === 'save' ? 'Salvar' : 'Excluir'} ${oneAlarm ? 'despertador' : 'evento'} recorrente`}
    icon="repeat-outline" close={() => setConfirmation(undefined)}>
    {(selected || parent) && <Txt size={13} muted>
      {DateTime.fromISO(occurrenceDraft(original, selected).startDay).toFormat('dd/MM/yyyy')}
    </Txt>}
    {confirmation.action === 'delete' && managed && !confirmation.entry && <Txt size={12} muted>Também exclui no Google Agenda.</Txt>}
    {review && wholeSeriesOnly(confirmation.entry) && <Txt size={12} muted>Esta mudança fica só no Life e, numa série do Google, vale para todos os eventos.</Txt>}
    <View accessibilityRole="radiogroup">
      {(review ? [rangeScope, ...recurringScopes.filter(option => option.id !== 'this')] : [...recurringScopes, rangeScope])
        .filter(option => option.id === 'all' || (selected || parent) && !(review && wholeSeriesOnly(confirmation.entry)) && (option.id !== 'following' || isOrganizer))
        .map(option => <RadioRow key={option.id} label={option.label} selected={confirmation.scope === option.id}
          choose={() => setConfirmation({ ...confirmation, scope: option.id,
            untilDay: confirmation.untilDay ?? occurrenceDraft(original, selected, parent).startDay })} />)}
    </View>
    {confirmation.scope === 'until' && <>
      {/* A date field fills its row; alone in a column it would collapse under the text below. */}
      <View style={s.row}><DateField label="Até o dia" value={confirmation.untilDay ?? ''} change={untilDay => setConfirmation({ ...confirmation, untilDay })} /></View>
      <Txt size={12} muted>{(() => {
        const count = rangeCount(confirmation);
        const limit = managed && count > maxRangeOccurrences ? ` No Google, o limite é de ${maxRangeOccurrences} por vez.` : '';
        return `${count === 1 ? '1 ocorrência' : `${count} ocorrências`} da série neste período, além das que você já mudou à parte.${limit} Depois desse dia, a série continua como está.`;
      })()}</Txt>
    </>}
    <View style={s.wrap}>
      <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={() => setConfirmation(undefined)} />
      <Button title={confirmation.action === 'save' ? 'Salvar' : 'Excluir'} variant={confirmation.action === 'save' ? 'primary' : 'danger'}
        style={{ flex: 1 }} onPress={() => void applyRecurring(confirmation)} />
    </View>
  </ModalCard>}
  </View>;
}

export function CalendarEditor({ original, calendars, useCount, existing, save, remove, close }: {
  original: Calendar; calendars: Calendar[]; useCount: number; existing: boolean; save: (c: Calendar) => Promise<void>; remove: () => Promise<void>; close: () => void;
}) {
  const t = useTheme();
  const [draft, set] = useState(original);
  const creatable = canCreateIn(draft);
  const otherOutOfOffice = calendars.find(calendar => calendar.outOfOffice && calendar.id !== draft.id);
  const otherPreferred = calendars.find(calendar => calendar.preferred && calendar.id !== draft.id && canCreateIn(calendar)); const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(undefined);
    try { await run(); close(); } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  return <View style={s.screen}><ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    <Section title="Dados da agenda"><Field label="Nome" value={draft.name} onChangeText={name => set(d => ({ ...d, name }))} maxLength={60} />
      <Colors value={draft.color} change={color => set(d => ({ ...d, color }))} />
    </Section>
    <View style={[s.row, { gap: 10, paddingHorizontal: 4 }]}>
      <Icon name={draft.googleSource ? 'logo-google' : draft.imported ? 'document-text-outline' : 'phone-portrait-outline'} size={18} color={t.muted} />
      <View style={{ flex: 1 }}><Txt size={13} muted>{calendarOrigin(draft)}{creatable ? '' : '. Mostra os eventos, mas não recebe compromissos novos.'}</Txt></View>
    </View>
    <SettingsGroup title="Uso da agenda">
      {creatable && <Toggle icon="star-outline" label="Agenda preferencial" value={!!draft.preferred} onChange={preferred => set(d => ({ ...d, preferred }))}
        hint={draft.preferred || !otherPreferred ? 'Compromissos novos começam nesta agenda.' : `Hoje é ${otherPreferred.name}. Ativar aqui troca a preferencial.`} />}
      <Toggle icon="briefcase-outline" label="Afetada pelo Fora do escritório" value={!!draft.outOfOffice}
        onChange={outOfOffice => set(d => ({ ...d, outOfOffice }))}
        hint={draft.outOfOffice || !otherOutOfOffice ? 'O Fora do escritório é registrado nesta agenda. Só uma agenda pode ter esta opção.'
          : `Hoje é ${otherOutOfOffice.name}. Só uma agenda pode ter esta opção: ativar aqui troca a agenda.`} />
    </SettingsGroup>
  </ScrollView>
  <FormActions error={error}>
    <View style={s.wrap}>
      {existing && !draft.googleSource && <Button variant="danger" title="Excluir agenda" disabled={busy} onPress={() => {
        if (useCount) { setError('Mova ou exclua os compromissos desta agenda antes de excluí-la.'); return; }
        setConfirmRemoval(true);
      }} />}
      <Button title="Salvar agenda" busy={busy} style={{ flexGrow: 1 }}
        onPress={() => { if (!draft.name.trim()) setError('Informe um nome.'); else void action(() => save({ ...draft, name: draft.name.trim() })); }} />
    </View>
  </FormActions>
  {confirmRemoval && <ConfirmDialog title="Excluir agenda?" description={draft.name} confirmLabel="Excluir" danger icon="trash-outline"
    close={() => setConfirmRemoval(false)} confirm={() => void action(remove)} />}
  </View>;
}

const weekdayOrder = [7, 1, 2, 3, 4, 5, 6];
const weekdayLetters: Record<number, string> = { 7: 'D', 1: 'S', 2: 'T', 3: 'Q', 4: 'Q', 5: 'S', 6: 'S' };
const weekdayNames: Record<number, string> = { 7: 'Domingo', 1: 'Segunda-feira', 2: 'Terça-feira', 3: 'Quarta-feira', 4: 'Quinta-feira', 5: 'Sexta-feira', 6: 'Sábado' };

/** Days of the week as round toggles, Sunday first as on Brazilian calendars. */
function WeekdayCircles({ selected, toggle }: { selected: number[]; toggle: (weekday: number) => void }) {
  const t = useTheme();
  return <View accessibilityRole="none" style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 4 }}>
    {weekdayOrder.map(day => {
      const on = selected.includes(day);
      return <Pressable key={day} accessibilityRole="checkbox" accessibilityLabel={weekdayNames[day]} accessibilityState={{ checked: on }}
        onPress={() => toggle(day)} hitSlop={4}
        style={{ flex: 1, maxWidth: 48, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
          backgroundColor: on ? t.primary : t.alt, borderWidth: 1, borderColor: on ? t.primary : t.border }}>
        <Txt bold color={on ? t.onPrimary : t.text}>{weekdayLetters[day]}</Txt>
      </Pressable>;
    })}
  </View>;
}
