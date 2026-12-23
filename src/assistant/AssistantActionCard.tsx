import { DateTime } from 'luxon';
import { useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { alarmDuration } from '../alarms/alarmLabels';
import { EntryEditor } from '../editor/Editor';
import { editorBack } from '../editor/editorBack';
import {
  attendanceFor, canCreateIn, entryAlerts, eventAlarms, eventStatus, eventStatuses, frequencies, nextAlarmTime, onClock, repeats, skippedDays, weekdayLabels,
  type Calendar, type Entry,
} from '../model';
import { recurringScopes, type RecurringScope } from '../model/recurringEvents';
import { loadAssistantParent, loadAssistantTargets } from '../storage';
import { errorMessage } from '../shared/text';
import { useLocalQuery } from '../shared/useLocalQuery';
import { Button, Card, ChoiceField, ErrorLabel, Icon, ModalHeading, ModalSurface, Txt, s, useTheme } from '../ui';
import {
  categoryLabel, operationLabel, preferredCalendar, presentSelection, previewEdit, type Approval, type AssistantAction, type ProposalEdit,
  type Target,
} from './actions';

const dayLabel = (day: string) => DateTime.fromISO(day).toFormat('dd/MM/yyyy');
const targetKey = (target: Target) => `${target.entry.id}|${target.occurrenceKey ?? ''}`;
const onOff = (value: boolean) => value ? 'Sim' : 'Não';

function EntryDetails({ entry: saved, calendars, showExtra = false }: { entry: Entry; calendars: Calendar[]; showExtra?: boolean }) {
  const entry = onClock(saved);
  const calendar = calendars.find(item => item.id === entry.calendarId);
  const alarm = entry.kind === 'alarm';
  const end = alarm || entry.allDay ? '' : ` → ${entry.endDay === entry.startDay ? '' : dayLabel(entry.endDay) + ' às '}${entry.endTime}`;
  const days = entry.weekdays.length ? entry.weekdays.map(day => weekdayLabels[day - 1]).join(', ') : '';
  const repeat = entry.icalSeries ? 'Série importada' : days ? `${frequencies[entry.frequency]} · ${days}` : frequencies[entry.frequency];
  const alerts = entryAlerts(entry, calendar);
  const wake = alerts.alarm;
  const next = alarm && nextAlarmTime(entry, DateTime.local());
  const notices = alerts.notification ? (entry.offsets.length ? entry.offsets : [0])
    .map(offset => offset ? `${alarmDuration(offset)} antes` : 'no horário').join(', ') : '';
  return <View style={{ gap: 4 }}>
    <Txt bold>{entry.title}</Txt>
    <Txt size={13}>{dayLabel(entry.startDay)}{entry.allDay ? ` · Dia inteiro${entry.startDay === entry.endDay ? '' : ` até ${dayLabel(entry.endDay)}`}`
      : ` às ${entry.startTime}${end}`}</Txt>
    {!alarm && <View style={s.row}>
      <Icon name="calendar-outline" size={15} color={calendar?.color} />
      <View style={{ flex: 1 }}><Txt size={13}>Agenda · {calendar?.name ?? 'Sem agenda'}</Txt></View>
    </View>}
    <Txt size={12} muted>{alarm ? `${entry.enabled ? 'Ativo' : 'Desativado'} · ${repeat}` : repeat}</Txt>
    {!!next && <Txt size={12} muted>Próximo disparo · {DateTime.fromMillis(next).toFormat('dd/MM HH:mm')}</Txt>}
    {alarm && <Txt size={12} muted>{entry.sound === 'silent' ? 'Sem som' : entry.alarmTone?.title ?? 'Alerta padrão'} · Vibrar {onOff(entry.vibrate)}
      {' · '}Soneca {alarmDuration(entry.snooze)} · Toque {alarmDuration(entry.ringMinutes ?? 5)}</Txt>}
    {alarm && entry.alarmNoticeOffset != null && <Txt size={12} muted>Aviso {alarmDuration(entry.alarmNoticeOffset)} antes</Txt>}
    {alarm && !!entry.skipDay && <Txt size={12} muted>Pular {skippedDays(entry.skipDay).map(dayLabel).join(', ')}</Txt>}
    {!alarm && !!entry.location && <Txt size={13}>{entry.location}</Txt>}
    {!alarm && !!entry.description && <Txt size={13}>{entry.description}</Txt>}
    {!alarm && !!notices && <Txt size={12} muted>Notificar · {notices}</Txt>}
    {!alarm && wake && <Txt size={12} muted>Despertar · {eventAlarms(entry).map(item => item.alarmOffset ? `${alarmDuration(item.alarmOffset)} antes` : 'no horário').join(', ')}</Txt>}
    {!alarm && showExtra && <>
      <Txt size={12} muted>{eventStatuses[eventStatus(entry)]} · {attendanceFor(entry) === 'online' ? 'Online' : 'Presencial'}
        {' · '}Cronograma {onOff(entry.includeInTimeline === true)} · {entry.busy ? 'Ocupado' : 'Livre'} · Visibilidade {entry.visibility === 'private' ? 'privada' : entry.visibility === 'public' ? 'pública' : 'padrão'}</Txt>
      {!!entry.until && <Txt size={12} muted>Repetir até {dayLabel(entry.until)}</Txt>}
      {!!entry.guests && <Txt size={12} muted>Participantes · {entry.guests}</Txt>}
      {!!entry.meeting && <Txt size={12} muted>{entry.meeting}</Txt>}
      {!!entry.color && <Txt size={12} muted>Cor · {entry.color}</Txt>}
    </>}
  </View>;
}

export type DraftReview = { target: string; edit: ProposalEdit; targetId?: string; scope?: RecurringScope };

export function AssistantActionCard({ action, calendars, disabled, confirm, deny, viewEvent, review, updateReview }: {
  action: AssistantAction; calendars: Calendar[]; disabled: boolean; confirm: (approval: Approval) => void;
  deny: () => void; viewEvent: (entry: Entry) => void; review?: DraftReview; updateReview: (review?: DraftReview) => void;
}) {
  const t = useTheme();
  const [editing, setEditing] = useState(false);
  const [targetId, setTargetId] = useState(review?.targetId);
  const [selectedScope, setScope] = useState(review?.scope);
  const [version, refresh] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const pending = action.state === 'pending';
  const needsTarget = pending && (action.operation === 'edit' || action.operation === 'delete');
  const targets = useLocalQuery(needsTarget ? 'targets' : undefined, version, () => loadAssistantTargets(action));
  const target = targets.value?.items.find(item => targetKey(item) === targetId) ??
    (targets.value?.items.length === 1 ? targets.value.items[0] : undefined);
  const parentRead = useLocalQuery(target?.entry.icalParentId, version, () => loadAssistantParent(target!.entry.icalParentId!));
  const parent = parentRead.value?.entry;
  const waitingParent = !!target?.entry.icalParentId && parentRead.value === undefined && !parentRead.error;
  const recurring = !!target && target.entry.kind !== 'alarm' && (repeats(parent ?? target.entry) || !!parent);
  const canScopeOccurrence = !!target?.occurrenceDay || !!parent;
  const scope = selectedScope ?? action.scope ?? '';
  const managed = !!(target?.entry.googleSource || target?.entry.googlePending || parent?.googleSource || parent?.googlePending);
  // New commitments go only to agendas that receive them: writable Google agendas or agendas created in the Life.
  const eligible = calendars.filter(calendar => calendar.id !== 'alarms' && (canCreateIn(calendar) || calendar.id === target?.entry.calendarId));
  const needsCalendar = action.kind === 'event' && (action.operation === 'create' || action.operation === 'edit' && !!action.changes?.calendar);
  const selected = needsCalendar ? preferredCalendar(eligible, action.changes?.calendar) : undefined;
  const approval: Approval = { calendarId: selected?.id, targetId: target?.entry.id, targetRevision: target?.revision,
    parentRevision: parentRead.value?.revision, scope: scope || undefined, occurrenceDay: target?.occurrenceDay, occurrenceKey: target?.occurrenceKey };
  let next = action.entry && { ...action.entry, calendarId: selected?.id ?? null };
  let issue: string | undefined;
  if (target && action.operation === 'edit' && !managed && !waitingParent) {
    try {
      next = { ...previewEdit(action, target.entry, parent, approval, DateTime.local(), calendars.find(calendar => calendar.id === target.entry.calendarId)), calendarId: selected?.id ?? target.entry.calendarId };
      approval.editSnapshot = JSON.stringify(next);
    } catch (error) {
      issue = errorMessage(error, 'Os dados desta alteração são inválidos.');
    }
  }
  if (managed) issue = 'Este compromisso é do Google Agenda. Edite ou exclua pela Agenda do Life ou pelo Google.';
  if (recurring && scope && scope !== 'all' && !canScopeOccurrence) issue = 'Peça novamente informando a data da ocorrência.';
  const reviewTarget = JSON.stringify([target && targetKey(target), target?.revision, parentRead.value?.revision, scope, selected?.id]);
  const edited = review?.target === reviewTarget ? review.edit : undefined;
  const draft = edited?.entry ?? next;
  const ready = !disabled && !issue &&
    (!needsTarget || !!target && !waitingParent && !parentRead.error && (!recurring || !!scope));
  const canEdit = ready && !!draft && (action.operation === 'create' || action.operation === 'edit');
  const calendarId = edited ? edited.entry.calendarId : selected?.id;
  const enabled = ready && (!needsCalendar || eligible.some(calendar => calendar.id === calendarId));
  const closeEditor = () => { Keyboard.dismiss(); setEditing(false); };

  if (!pending) {
    const entries = action.result?.entries ?? [];
    return <Card style={{ padding: 10, gap: 8 }}>
      <Txt bold size={14}>{action.result?.message ?? (action.state === 'denied' ? 'Ação negada.' : 'Ação confirmada.')}</Txt>
      {(showAll ? entries : entries.slice(0, 4)).map((entry, index) => <View key={`${entry.id}:${index}`} style={{ paddingBottom: 8, borderBottomWidth: 1, borderColor: t.border }}>
        <EntryDetails entry={entry} calendars={calendars} showExtra />
      </View>)}
      {entries.length > 4 && <Button title={showAll ? 'Mostrar menos' : 'Mostrar todos os resultados'} variant="secondary" onPress={() => setShowAll(value => !value)} />}
      {entries.length === 1 && action.operation !== 'view' && <Button title={action.kind === 'alarm' ? 'Ver despertadores' : 'Ver na agenda'}
        variant="secondary" onPress={() => viewEvent(entries[0])} />}
    </Card>;
  }

  return <Card style={{ padding: 10, gap: 8 }}>
    <Txt bold size={16}>{operationLabel[action.operation]} {categoryLabel[action.kind]}</Txt>
    {!!presentSelection(action.selector) && <Txt size={13} muted>{presentSelection(action.selector)}</Txt>}
    {action.operation === 'view' && <Txt size={13} muted>Os resultados aparecem nesta conversa, no aparelho, depois da confirmação.</Txt>}
    {needsTarget && <>
      {!targets.value && !targets.error && <ActivityIndicator color={t.accent} />}
      {targets.value?.items.length ? <ChoiceField label="Escolher o registro"
        options={targets.value.items.map(item => ({ id: targetKey(item),
          label: `${item.entry.title} · ${dayLabel(item.day)} ${item.entry.allDay ? 'dia inteiro' : item.time}${item.calendar ? ` · ${item.calendar}` : ''}` }))}
        value={target ? targetKey(target) : ''} change={id => { updateReview(); setScope(undefined); setTargetId(id); }} /> : null}
      {targets.value?.items.length === 0 && <Txt muted>Nenhum registro encontrado. Peça novamente com outro nome ou data.</Txt>}
      {targets.value?.hasMore && <Txt muted size={12}>Muitos resultados. Você pode pedir novamente com um filtro mais específico.</Txt>}
      <ErrorLabel message={targets.error ?? parentRead.error} />
      <Button title="Atualizar resultados" variant="secondary" disabled={disabled} onPress={() => refresh(value => value + 1)} />
    </>}
    {recurring && <ChoiceField label="Quais eventos da série?" value={scope}
      options={recurringScopes.filter(item => canScopeOccurrence || item.id === 'all').map(item => ({ ...item }))}
      change={value => { if (value) { updateReview(); setScope(value); } }} />}

    {target && <View style={{ gap: 4 }}>
      <Txt size={12} muted>{action.operation === 'edit' ? 'Registro atual' : 'Registro a excluir'}</Txt>
      <EntryDetails entry={target.detail} calendars={calendars} />
    </View>}
    {draft && <View style={{ gap: 4 }}>
      <Txt size={12} muted>{edited ? 'Prévia editada' : action.operation === 'edit' ? 'Como vai ficar' : 'Prévia'}</Txt>
      <EntryDetails entry={draft} calendars={calendars} showExtra />
    </View>}
    {canEdit && <Button title="Editar proposta" icon="pencil-outline" variant="secondary"
      onPress={() => { Keyboard.dismiss(); setEditing(true); }} />}
    {editing && canEdit && <ProposalEditor draft={draft} series={parent ?? target?.entry} keepImportedRepeat={edited?.keepImportedRepeat}
      calendars={eligible} existing={action.operation === 'edit'} occurrenceOnly={recurring && scope === 'this'}
      close={closeEditor} apply={edit => updateReview({ target: reviewTarget, edit, targetId, scope: selectedScope })} />}
    <ErrorLabel message={issue} />
    {needsCalendar && !calendarId && <Txt muted size={13}>{eligible.length
      ? 'Escolha a agenda em Editar proposta.' : 'Crie uma agenda no Life para salvar o compromisso.'}</Txt>}
    <Button title={action.operation === 'view' ? 'Confirmar e visualizar' : action.operation === 'delete' ? 'Confirmar exclusão' : 'Confirmar e salvar'}
      variant={action.operation === 'delete' ? 'danger' : 'primary'} disabled={!enabled} onPress={() => confirm({ ...approval, edited })} />
    <Button title="Negar ação" variant="secondary" disabled={disabled} onPress={deny} />
  </Card>;
}

function ProposalEditor({ draft, series, keepImportedRepeat, calendars, existing, occurrenceOnly, close, apply }: {
  draft: Entry; series?: Entry; keepImportedRepeat?: boolean; calendars: Calendar[]; existing: boolean; occurrenceOnly: boolean;
  close: () => void; apply: (edit: ProposalEdit) => void;
}) {
  const t = useTheme();
  const { top } = useSafeAreaInsets();
  const requestClose = () => { if (!editorBack.current?.()) close(); };
  return <ModalSurface layout="page" close={requestClose}>
    <SafeAreaView style={[s.screen, { backgroundColor: t.background }]}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={s.screen}>
        <View style={{ padding: 12, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          <ModalHeading title="Editar proposta" icon="pencil-outline" close={requestClose} />
        </View>
        <EntryEditor original={draft} calendars={calendars} existing={existing} revision={0} close={close}
          proposal={{ apply, series, occurrenceOnly, keepImportedRepeat }} />
      </KeyboardAvoidingView>
    </SafeAreaView>
  </ModalSurface>;
}
