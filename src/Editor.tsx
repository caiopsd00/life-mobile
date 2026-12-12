import { DateTime } from 'luxon';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, TextInput, View } from 'react-native';
import { AlarmControls, alarmDuration, alarmPauseSummary } from './AlarmSettings';
import { alarmGroupName } from './alarmList';
import { GoogleGuestPicker, SyncedGoogleDetails } from './GoogleGuests';
import { EventColorField, RepeatField } from './EventPickers';
import { alarmPauseFor, alarmTitle, attendanceFor, canCreateIn, changeEntryAlert, colorNames, colors, dayKey, defaultAlarmTitle, entryAlerts, eventAlarms, eventStatus, eventStatuses, frequencies, labels, maxNotificationAdvance,
  newEventAlarm, nextAlarmFiring, occurrenceStatusKey, repeats, nextAlarmTime, scheduleStandaloneAlarm, standaloneWeekdays, validateEntry,
  type Attendance, type Calendar, type Entry, type EventAlarm, type EventStatus } from './model';
import { reviewedProposal, type ProposalEdit } from './chatgpt/actions';
import { calendarOrigin } from './CalendarList';
import { editImportedTiming } from './icalSchedule';
import { isWorkspaceAccount, preferredOutOfOfficeCalendar } from './googleCalendar/create';
import { occurrenceDraft, recurringOccurrence, recurringScopes, type RecurringAction, type RecurringScope } from './recurringEvents';
import { guestEmails, isGuestEmail, rememberGuests, type ContactSuggestion } from './googleCalendar/people';
import { applyGoogleReminders, localGoogleEventSettings } from './googleCalendar/projection';
import { loadGuestSuggestions } from './storage';
import { errorMessage } from './text';
import { useLocalQuery } from './useLocalQuery';
import { nextRingLabel, repeatLabel } from './alarmLabels';
import { Button, Card, Chip, ChoiceField, ConfirmDialog, DateField, DurationField, Field, FormActions, Icon, IconButton, ModalCard, RadioRow, Section, SettingsGroup, TimeField, Toggle, Txt, s, useTheme } from './ui';

const noGuests: ContactSuggestion[] = [];
const kinds = ['event', 'away'] as const;
const modalities: { id: Attendance; label: string }[] = [{ id: 'inPerson', label: 'Presencial' }, { id: 'online', label: 'Online' }];
const visibilities = [{ id: 'default', label: 'Padrão' }, { id: 'private', label: 'Privado' }, { id: 'public', label: 'Público' }] as const;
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
/** The open editor answers the Android back button first, so unsaved changes are not lost by accident. */
export const editorBack: { current?: () => boolean } = {};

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
  save: (entry: Entry) => Promise<void>; publish: (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string) => Promise<void>; createMeet: (id: string) => Promise<void>;
  cancelPublish: (id: string) => Promise<void>; remove: (id: string) => Promise<void>;
};
type DraftReview = { apply: (edit: ProposalEdit) => void; series?: Entry; occurrenceOnly?: boolean; keepImportedRepeat?: boolean };

export function EntryEditor({ original, parent, occurrence, occurrenceStatus, calendars, revision, existing, timelineDefault, initialAlarmId, alarmDefaults, save, publish, createMeet, cancelPublish, remove, changeRecurring, close, review, proposal }: {
  original: Entry; parent?: Entry; occurrence?: string; occurrenceStatus?: string; calendars: Calendar[]; revision: number; existing: boolean; timelineDefault?: boolean; initialAlarmId?: string;
  /** Starting settings for alarms added to a commitment. */
  alarmDefaults?: Partial<EventAlarm>;
  close: () => void;
  review?: { previous?: () => void; skip: () => void };
} & (EntryEditorActions & { proposal?: never } | Partial<Record<keyof EntryEditorActions, never>> & { proposal: DraftReview })) {
  const t = useTheme();
  const managed = !!(original.googleSource || original.googlePending);
  const series = proposal?.series ?? parent ?? original;
  const scoped = !proposal && existing && !managed && !series.googleSource && !series.googlePending && series.kind !== 'alarm' && repeats(series);
  const selected = useMemo(() => scoped && !parent ? recurringOccurrence(original, occurrence, occurrenceStatus) : undefined,
    [scoped, parent, original, occurrence, occurrenceStatus]);
  const statusKey = occurrenceStatus ?? (selected && occurrenceStatusKey(selected));
  const [initial] = useState(() => {
    const entry = occurrenceDraft(original, selected, parent);
    return entry.kind === 'alarm' && entry.title === defaultAlarmTitle ? { ...entry, title: '' } : entry;
  });
  const [edited, set] = useState(initial); const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [expandedAlarm, setExpandedAlarm] = useState<string | null>(() => initialAlarmId ?? eventAlarms(original)[0].id);
  const [addMeet, setAddMeet] = useState(false);
  const [guestQuery, setGuestQuery] = useState('');
  const [prompt, setPrompt] = useState<'discard' | 'interrupt' | 'delete'>();
  const [inviteConfirmation, setInviteConfirmation] = useState<{ entry: Entry; sender: string; calendar: string; emails: string[] }>();
  const [keepImportedRepeat, setKeepImportedRepeat] = useState(proposal?.keepImportedRepeat ?? !!series.icalSeries);
  const [confirmation, setConfirmation] = useState<{ action: 'save' | 'delete'; scope: RecurringScope; entry?: Entry }>();
  const newOutOfOffice = !proposal && !existing && edited.kind === 'away';
  const outOfOfficeCalendar = edited.kind === 'away' ? preferredOutOfOfficeCalendar(calendars) : undefined;
  const managedDraft = { ...original, ...localGoogleEventSettings(edited) };
  const draft = managed ? managedDraft.googleDetails && !managedDraft.googleAlertOverride
    ? applyGoogleReminders(managedDraft, managedDraft.googleDetails) : managedDraft :
    newOutOfOffice && edited.calendarId === null ? { ...edited, calendarId: outOfOfficeCalendar?.id ?? null } : edited;
  const isAlarm = draft.kind === 'alarm'; const calendar = calendars.find(c => c.id === draft.calendarId);
  // Holidays, read-only Google agendas and imported copies do not receive commitments; an existing one keeps its own agenda.
  const pickerCalendars = calendars.filter(c => canCreateIn(c) || c.id === original.calendarId);
  const markedOutOfOffice = calendars.find(c => c.outOfOffice);
  const outOfOfficeFixed = draft.kind === 'away' && !!markedOutOfOffice && draft.calendarId === markedOutOfOffice.id;
  const guestCalendar = advanced && !managed && draft.kind === 'event' ? draft.calendarId ?? undefined : undefined;
  const { value: localGuestSuggestions } = useLocalQuery(guestCalendar, revision,
    () => loadGuestSuggestions(guestCalendar!));
  const changeGuests = useCallback((guests: string, contacts: ContactSuggestion[]) => set(current =>
    ({ ...current, guests, guestContacts: rememberGuests(guests, current.guestContacts, contacts) })), []);
  const enrichGuests = useCallback((contacts: ContactSuggestion[]) => set(current =>
    ({ ...current, guestContacts: rememberGuests(current.guests, current.guestContacts, contacts) })), []);
  const alerts = entryAlerts(draft, calendar);
  const wakes = isAlarm ? draft.enabled : alerts.alarm;
  const notifies = alerts.notification;
  const alarmCards = wakes ? eventAlarms(draft) : [];
  const notificationOffsets = draft.offsets.length ? draft.offsets : [0];
  const orderedNotificationOffsets = [...new Set(notificationOffsets)].sort((a, b) => a - b);
  const alarmNow = DateTime.local();
  // What the alarm will do once saved: saving switches it on and moves a past one-time alarm forward.
  const nextRing = isAlarm ? (nextAlarmFiring({ ...draft, enabled: true }, alarmNow)
    ?? nextAlarmFiring(scheduleStandaloneAlarm({ ...draft, enabled: true }, alarmNow), alarmNow))?.at : undefined;
  const attendance = attendanceFor(draft);
  const canPublish = !proposal && !existing && (draft.kind === 'event' && !!calendar?.googleWritable ||
    newOutOfOffice && !!calendar?.googlePrimaryWritable && isWorkspaceAccount(calendar.googlePrimaryAccount));
  const canPublishMeet = canPublish && draft.kind === 'event' && !!calendar?.googleMeetSupported;
  const canAddMeet = !proposal && draft.kind === 'event' && !!draft.googleEventId && !!calendar?.googleMeetSupported;
  const meetLink = /^https:\/\/meet\.google\.com\//i.test(draft.meeting.trim()) ? draft.meeting.trim() : '';
  const requestMeet = async () => {
    setBusy(true); setError(undefined);
    try { await createMeet?.(draft.id); }
    catch (error) { setError(saveError(error)); }
    finally { setBusy(false); }
  };
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => set(d => ({
    ...d, [key]: value, ...(d.googleSource && (key === 'offsets' || key === 'notificationTime') ? { googleAlertOverride: true } : {}),
  }));
  const toggleAlert = (alert: 'alarm' | 'notification', value: boolean) => set(d => ({
    ...changeEntryAlert(d, calendar, alert, value),
    ...(d.googleSource && alert === 'notification' ? { googleAlertOverride: true } : {}),
  }));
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
  const submit = async (entry = draft, send = false, invite?: { sender?: string }) => {
    const pendingGuests = !managed && entry.kind === 'event' ? guestEmails(guestQuery) : [];
    if (pendingGuests.some(email => !isGuestEmail(email))) { setError('Informe um e-mail válido ou selecione um contato.'); return; }
    const guests = pendingGuests.length ? guestEmails([entry.guests, ...pendingGuests].join(',')).join(', ') : entry.guests;
    const guestContacts = !managed && entry.kind === 'event' && (entry.guestContacts || pendingGuests.length)
      ? rememberGuests(guests, entry.guestContacts, localGuestSuggestions ?? noGuests) : entry.guestContacts;
    const title = entry.title.trim() || (entry.kind === 'alarm' ? defaultAlarmTitle : '');
    // Saving an alarm switches it on, as clock apps do; the list's switch turns it off.
    const timed = { ...entry, guests, guestContacts, title, zone: entry.zone.trim(),
      ...(entry.alarmGroup !== undefined && { alarmGroup: alarmGroupName(entry.alarmGroup) }),
      ...(entry.alarms && { alarms: entry.alarms.map(alarm => alarm.alarmGroup === undefined ? alarm
        : { ...alarm, alarmGroup: alarmGroupName(alarm.alarmGroup) }) }),
      ...(isAlarm ? { endDay: entry.startDay, alarmTime: entry.startTime, allDay: false, ...(proposal ? {} : { enabled: true }) } : {}) };
    const passed = timed.frequency === 'none' && +DateTime.fromISO(`${timed.startDay}T${timed.startTime}`, { zone: timed.zone }) <= Date.now();
    const reschedule = !proposal && isAlarm && (!existing || passed || timed.startTime !== original.startTime || timed.frequency !== original.frequency
      || timed.weekdays.join(',') !== original.weekdays.join(','));
    const normalized = reschedule ? scheduleStandaloneAlarm(timed) : timed;
    const invalid = validateEntry(scoped || proposal?.occurrenceOnly ? { ...normalized, until: '' } : normalized);
    const unassigned = existing && original.calendarId === null && normalized.calendarId === null;
    if (invalid || (!isAlarm && !calendar && !unassigned)) { setError(invalid || 'Selecione uma agenda.'); return; }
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
      setConfirmation({ action: 'save', scope: !review && (selected || parent) ? 'this' : 'all', entry: normalized });
      return;
    }
    setBusy(true); setError(undefined);
    try {
      const adjusted = original.icalSeries && !keepImportedRepeat ? { ...normalized, icalSchedule: undefined, icalSeries: undefined } :
        !managed ? editImportedTiming(original, normalized) : normalized;
      await (send ? publish?.(adjusted, canPublishMeet && addMeet, !!invite?.sender, invite?.sender) : save?.(adjusted)); close();
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  const latest = useRef({ edited, guestQuery, busy });
  latest.current = { edited, guestQuery, busy };
  useEffect(() => {
    const back = () => {
      const { edited: current, guestQuery: pending, busy: saving } = latest.current;
      if (saving) return true;
      if (JSON.stringify(current) === JSON.stringify(initial) && !pending.trim()) return false;
      setPrompt('discard');
      return true;
    };
    editorBack.current = back;
    return () => { if (editorBack.current === back) editorBack.current = undefined; };
  }, [initial]);
  const applyRecurring = async () => {
    if (!confirmation) return;
    const { scope, entry } = confirmation;
    setConfirmation(undefined); setBusy(true); setError(undefined);
    try {
      await changeRecurring?.({ series, original, occurrence: selected, scope, edited: entry, keepImportedRepeat,
        newId: entry && scope !== 'all' ? randomUUID() : undefined });
      close();
    } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  const deleteRecord = () => {
    if (scoped) {
      setError(undefined);
      setConfirmation({ action: 'delete', scope: !review && (selected || parent) ? 'this' : 'all' });
      return;
    }
    setPrompt('delete');
  };
  const secondaryAction = draft.googlePending ? <Button title="Interromper envio" variant="secondary" disabled={busy} onPress={() => setPrompt('interrupt')} />
    : existing && !managed ? <Button variant="danger" title="Excluir" disabled={busy} onPress={deleteRecord} /> : null;

  return <View style={s.screen}><ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    {draft.googlePending ? <Section title="Envio ao Google pendente">
      <Txt muted size={13}>{draft.googlePending.problem || 'O compromisso já está no Life e será enviado quando houver conexão e permissão.'}</Txt>
    </Section> : managed && <Txt size={13} muted>Evento do Google Agenda. Edite os dados sincronizados no Google e as preferências locais no Life.</Txt>}
    {!isAlarm && !managed && !proposal && <View style={s.wrap}>{kinds.map(kind => <Chip key={kind} text={labels[kind]} selected={kind === draft.kind}
      onPress={() => changeKind(kind)} />)}</View>}
    {!isAlarm && <Field label="Título" placeholder="Adicionar título" value={draft.title} editable={!managed} onChangeText={v => update('title', v)} maxLength={140} />}
    {!isAlarm && <Section title="Agenda">
      <CalendarPicker calendars={pickerCalendars} selected={draft.calendarId} allowUnassigned={existing && original.calendarId === null}
        readOnly={managed || outOfOfficeFixed} change={id => update('calendarId', id)} />
      {outOfOfficeFixed && <Txt size={12} muted>Agenda escolhida para o Fora do escritório em Agendas.</Txt>}
      {!managed && !pickerCalendars.length && <Txt size={12} muted>Nenhuma agenda recebe compromissos. Autorize o envio em Agendas → Google Agenda ou crie uma agenda local.</Txt>}
      {canPublish && <View style={[s.row, { gap: 6 }]}><Icon name="cloud-upload-outline" size={15} color={t.muted} />
        <View style={{ flex: 1 }}><Txt size={12} muted>Ao salvar, o compromisso vai direto para o Google Agenda.</Txt></View></View>}
      {newOutOfOffice && <Toggle label="Recusar apenas novos convites em conflito" value={draft.awayDeclineNew !== false}
        hint={canPublish ? 'Vale após o envio ao Google. As reuniões já marcadas são preservadas.'
          : 'Conecte a conta de trabalho e autorize o envio pela agenda principal.'}
        onChange={v => update('awayDeclineNew', v)} />}
    </Section>}
    {!isAlarm && <Section title={statusKey ? 'Status desta ocorrência' : 'Status'}>
      <ChoiceField label="Status" icon="flag-outline" value={eventStatus(draft, statusKey)} options={statusOptions}
        change={status => set(current => statusKey
          ? { ...current, occurrenceStatuses: { ...current.occurrenceStatuses, [statusKey]: status } }
          : { ...current, status })} />
    </Section>}
    {isAlarm ? <>
      <TimeField hero label="Horário do despertador" value={draft.startTime} change={startTime} />
      {proposal && <DateField label="Data inicial" value={draft.startDay} change={startDate} />}
    </> : <Section title="Data e horário">
      {managed ? <Txt>{draft.startDay}{draft.allDay ? ' · Dia inteiro' : ` · ${draft.startTime}–${draft.endTime}`}</Txt>
      : <><Toggle label="Dia inteiro" value={draft.allDay} onChange={v => update('allDay', v)} />
        <View style={s.row}><DateField label="Início" value={draft.startDay} change={startDate} />{!draft.allDay && <TimeField label="Hora inicial" value={draft.startTime} change={startTime} />}</View>
        <View style={s.row}><DateField label={draft.allDay ? 'Último dia' : 'Término'} value={draft.endDay} change={v => update('endDay', v)} />{!draft.allDay && <TimeField label="Hora final" value={draft.endTime} change={v => update('endTime', v)} />}</View></>}
    </Section>}
    {isAlarm ? <>
      <WeekdayCircles selected={standaloneWeekdays(draft)} toggle={toggleWeekday} />
      <View style={[s.between, { paddingHorizontal: 4 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt bold>Próximo alarme</Txt>
          <Txt muted size={13}>{nextRing ? nextRingLabel(DateTime.fromMillis(nextRing), DateTime.local()) : 'Sem disparo previsto'}</Txt>
        </View>
        <Txt muted size={13}>{repeatLabel(draft)}</Txt>
      </View>
    </> : !proposal?.occurrenceOnly && <Section title="Repetição">
      {managed ? <Txt muted>{draft.icalSeries ? 'Série do Google Agenda' : frequencies[draft.frequency]}</Txt> :
        <RepeatField entry={draft} imported={series.icalSeries ? (keepImportedRepeat ? 'selected' : 'available') : false} change={values => {
          setKeepImportedRepeat(values === 'imported');
          set(d => ({ ...d, ...(values === 'imported' ? { frequency: series.frequency, interval: series.interval, weekdays: series.weekdays, until: series.until } : values) }));
        }} />}
      {!managed && series.icalSeries && !keepImportedRepeat && <Txt muted size={12}>A nova regra substitui a repetição importada. As ocorrências já alteradas ficam como compromissos avulsos.</Txt>}
    </Section>}
    {isAlarm ? <AlarmControls entry={draft} alarm={eventAlarms(draft)[0]} standalone change={editAlarm} nameRow={
      <View style={[s.row, { minHeight: 58, paddingHorizontal: 16, gap: 12 }]}>
        <Icon name="pricetag-outline" size={22} color={t.accent} />
        <Txt bold>Nome</Txt>
        <TextInput accessibilityLabel="Nome do despertador" value={draft.title} onChangeText={v => update('title', v)} maxLength={140}
          placeholder={defaultAlarmTitle} placeholderTextColor={t.muted} returnKeyType="done"
          style={{ flex: 1, minHeight: 48, textAlign: 'right', color: t.text, fontSize: 15 }} />
      </View>} /> : <Card>
      <Toggle label="Tocar como despertador" hint="Toca em tela cheia, como um alarme." value={wakes} onChange={v => toggleAlert('alarm', v)} />
    </Card>}
    {!isAlarm && wakes && <>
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
    {!isAlarm && <Card>
      <Toggle label="Notificar" value={notifies} onChange={v => toggleAlert('notification', v)} />
      {draft.googleDetails && (draft.googleAlertOverride ?
        <Button title="Usar lembretes do Google" variant="secondary" onPress={() =>
          set(current => ({ ...applyGoogleReminders(current, draft.googleDetails), googleAlertOverride: false }))} /> :
        <Txt size={12} muted>Usa os lembretes de notificação do Google Agenda.</Txt>)}
      {notifies && <>
        {draft.allDay && <TimeField label="Hora da notificação" value={draft.notificationTime ?? draft.alarmTime} change={v => update('notificationTime', v)} />}
        {orderedNotificationOffsets.map((offset, index) => <View key={offset} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={s.screen}><DurationField label={orderedNotificationOffsets.length > 1 ? `Antecedência ${index + 1}` : 'Antecedência da notificação'}
            value={offset} max={maxNotificationAdvance} withDays change={minutes => update('offsets', [...new Set(notificationOffsets.map(n => n === offset ? minutes : n))])} /></View>
          {orderedNotificationOffsets.length > 1 && <IconButton icon="trash-outline" label={`Remover notificação ${index + 1}`}
            onPress={() => update('offsets', notificationOffsets.filter(n => n !== offset))} />}
        </View>)}
        {orderedNotificationOffsets.length < 6 && <DurationField label="Nova antecedência" displayText="Adicionar outra notificação"
          value={0} max={maxNotificationAdvance} withDays change={minutes => update('offsets', [...new Set([...notificationOffsets, minutes])])} />}
      </>}
    </Card>}
    {!isAlarm && <Section title="Modalidade">
      <ChoiceField label="Modalidade" icon="location-outline" value={attendance} options={modalities} change={v => update('attendance', v)} />
    </Section>}
    {!isAlarm && attendance === 'inPerson' && <Section title="Cronograma">
      <Toggle label="Mostrar no cronograma" value={draft.includeInTimeline ?? timelineDefault ?? false}
        onChange={value => update('includeInTimeline', value)} />
    </Section>}
    {!isAlarm && <Section title="Detalhes">
      <Field label="Local" value={draft.location} editable={!managed} onChangeText={v => update('location', v)} />
      <Field label="Descrição" value={draft.description} editable={!managed} multiline onChangeText={v => update('description', v)} />
      {meetLink && <Button title="Abrir Google Meet" icon="videocam-outline" variant="secondary"
        onPress={() => void Linking.openURL(meetLink).catch(() => setError('Não foi possível abrir o Google Meet.'))} />}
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
      {!managed && draft.kind === 'event' && <GoogleGuestPicker account={proposal ? undefined : calendar?.googleWriteAccount ?? calendar?.googleReadAccount}
        guests={draft.guests} savedContacts={draft.guestContacts} localContacts={localGuestSuggestions ?? noGuests}
        query={guestQuery} onQuery={setGuestQuery} onChange={changeGuests} onResolve={enrichGuests} />}
      <Button variant="secondary" title={advanced ? 'Ocultar mais opções' : 'Mais opções'} onPress={() => setAdvanced(a => !a)} />
      {advanced && <>
        {draft.googleDetails && <SyncedGoogleDetails details={draft.googleDetails} account={calendar?.googleReadAccount} meetLink={meetLink} savedContacts={draft.guestContacts} />}
        {managed && !draft.googleDetails?.attendees?.length && !!draft.guests &&
          <Field label="Participantes no Life" value={draft.guests} editable={false} />}
        <Field label="Link da videoconferência" value={draft.meeting} editable={!managed} keyboardType="url" autoCapitalize="none" onChangeText={v => update('meeting', v)} />
        {!managed && <>{!newOutOfOffice && <Toggle label="Ocupado" value={draft.busy} onChange={v => update('busy', v)} />}
        <Txt size={13} bold>Visibilidade</Txt><View style={s.wrap}>{visibilities.map(({ id, label }) => <Chip key={id} text={label} selected={draft.visibility === id} onPress={() => update('visibility', id)} />)}</View>
        {!proposal && <Txt muted size={12}>Essas opções também são usadas ao enviar o evento ao Google Agenda.</Txt>}</>}
      </>}
    </Section>}
    {!isAlarm && <Section title="Cor do compromisso">
      <EventColorField value={draft.color} calendarColor={draft.googleDetails?.color ?? calendar?.color ?? t.accent} change={v => update('color', v)} />
    </Section>}
  </ScrollView>
  <FormActions error={error}>
    {proposal ? <View style={s.wrap}>
      <Button title="Cancelar" onPress={close} variant="secondary" />
      <Button title="Atualizar prévia" icon="checkmark" style={{ flexGrow: 1 }} onPress={() => void submit()} />
    </View> : review ? <>
      <View style={s.wrap}>
        <Button title="Anterior" variant="secondary" disabled={busy || !review.previous} style={{ paddingHorizontal: 10 }} onPress={() => review.previous?.()} />
        <Button title="Pular" variant="secondary" disabled={busy} style={{ paddingHorizontal: 10 }} onPress={review.skip} />
        <Button title="Salvar e avançar" busy={busy} style={{ flexGrow: 1, paddingHorizontal: 10 }} onPress={() => void submit()} />
      </View>
      {secondaryAction}
    </> : <>
      <View style={s.wrap}>
        {secondaryAction}
        <Button title={managed ? 'Salvar preferências' : 'Salvar'} icon={canPublish ? 'cloud-upload-outline' : 'checkmark'} busy={busy}
          style={{ flexGrow: 1 }} onPress={() => void submit(draft, canPublish)} />
      </View>
    </>}
  </FormActions>
  {prompt === 'discard' && <ConfirmDialog title="Descartar alterações?" description="As mudanças feitas neste compromisso não foram salvas."
    confirmLabel="Descartar" cancelLabel="Continuar editando" danger icon="create-outline" close={() => setPrompt(undefined)} confirm={close} />}
  {prompt === 'interrupt' && <ConfirmDialog title="Interromper envio?" confirmLabel="Interromper" cancelLabel="Voltar" icon="cloud-offline-outline"
    description={draft.googlePending?.attempted ? 'O compromisso fica no Life. Se uma tentativa anterior já chegou ao Google, o evento também fica lá.' : 'O compromisso fica apenas no Life.'}
    close={() => setPrompt(undefined)} confirm={() => {
      setBusy(true); setError(undefined);
      void cancelPublish?.(draft.id).then(close, failure => { setError(saveError(failure)); setBusy(false); });
    }} />}
  {prompt === 'delete' && <ConfirmDialog title="Excluir este registro?" description="A exclusão cancela os alertas futuros desse registro."
    confirmLabel="Excluir" danger icon="trash-outline" close={() => setPrompt(undefined)} confirm={() => {
      setBusy(true); setError(undefined);
      void remove?.(draft.id).then(close, failure => { setError(saveError(failure)); setBusy(false); });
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
    <Button title="Salvar no Google sem convites" variant="secondary" onPress={() => {
      setInviteConfirmation(undefined);
      void submit(inviteConfirmation.entry, true, {});
    }} />
    <Button title="Cancelar" variant="secondary" onPress={() => setInviteConfirmation(undefined)} />
  </ModalCard>}
  {confirmation && <ModalCard title={confirmation.action === 'save' ? 'Salvar evento recorrente' : 'Excluir evento recorrente'}
    icon="repeat-outline" close={() => setConfirmation(undefined)}>
    {(selected || parent) && <Txt size={13} muted>
      {DateTime.fromISO(occurrenceDraft(original, selected).startDay).toFormat('dd/MM/yyyy')}
    </Txt>}
    <View accessibilityRole="radiogroup">
      {recurringScopes.filter(option => option.id === 'all' || selected || parent)
        .map(option => <RadioRow key={option.id} label={option.label} selected={confirmation.scope === option.id}
          choose={() => setConfirmation({ ...confirmation, scope: option.id })} />)}
    </View>
    <View style={s.wrap}>
      <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={() => setConfirmation(undefined)} />
      <Button title={confirmation.action === 'save' ? 'Salvar' : 'Excluir'} variant={confirmation.action === 'save' ? 'primary' : 'danger'}
        style={{ flex: 1 }} onPress={() => void applyRecurring()} />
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
      <Toggle icon="eye-outline" label="Mostrar na agenda e no cronograma" value={draft.visible} onChange={visible => set(d => ({ ...d, visible }))}
        hint="Ocultar não silencia os alertas dos compromissos." />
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
