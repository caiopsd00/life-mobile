import { DateTime } from 'luxon';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { EntryEditor } from '../editor/Editor';
import { editReachesGoogle } from '../../core/googleCalendar/update';
import { NotifyGuestsDialog } from '../editor/EditorDialogs';
import { editorBack } from '../editor/editorBack';
import { canCreateIn, repeats, type Calendar, type Entry } from '../../core/model';
import { recurringScopes, type RecurringScope } from '../../core/model/recurringEvents';
import { creationDefaults } from '../../core/settings/creationDefaults';
import { loadAssistantParent, loadAssistantTargets, loadDisplaySettings } from '../../core/storage';
import { errorMessage } from '../../core/shared/text';
import { onComputer } from '../shared/pointer';
import { useLocalQuery } from '../shared/useLocalQuery';
import { Button, Card, ChoiceField, ErrorLabel, ModalHeading, ModalSurface, Txt, s, useTheme } from '../ui';
import {
  categoryLabel, operationLabel, preferredCalendar, presentSelection, previewEdit, type Approval, type AssistantAction, type DraftReview, type ProposalEdit,
  type Target,
} from '../../core/assistant/actions';
import { EntryDetails, ProposalAlerts } from './EntryDetails';
import { dayText, newRepeat } from '../../core/assistant/entryText';
import { googleOccurrenceBlock, guestsToAsk } from '../../core/assistant/googleRules';
import { people, proposedChange } from '../../core/assistant/proposalAlerts';
import { useProposalAlerts } from './useProposalAlerts';

const onlyItem = new Set([0]);

/** Which occurrences of a series change, said in full. */
const scopeText = (scope: RecurringScope, day: string) => scope === 'this' ? `Só este evento, de ${day}. O resto da série não muda.`
  : scope === 'following' ? `Este evento, de ${day}, e todos os seguintes.` : 'A série toda, todos os dias.';

const targetKey = (target: Target) => `${target.entry.id}|${target.occurrenceKey ?? ''}`;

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
  const [asking, setAsking] = useState(false);
  const pending = action.state === 'pending';
  const { operation } = action;
  const needsTarget = pending && (action.operation === 'edit' || action.operation === 'delete');
  const targets = useLocalQuery(needsTarget ? 'targets' : undefined, version, () => loadAssistantTargets(action));
  const target = targets.value?.items.find(item => targetKey(item) === targetId) ??
    (targets.value?.items.length === 1 ? targets.value.items[0] : undefined);
  const parentRead = useLocalQuery(target?.entry.icalParentId, version, () => loadAssistantParent(target!.entry.icalParentId!));
  const parent = parentRead.value?.entry;
  const waitingParent = !!target?.entry.icalParentId && parentRead.value === undefined && !parentRead.error;
  const recurring = !!target && target.entry.kind !== 'alarm' && (repeats(parent ?? target.entry) || !!parent);
  const canScopeOccurrence = !!target?.occurrenceDay || !!parent;
  const managed = [target?.entry, parent].some(entry => entry?.googleSource || entry?.googlePending);
  // Of a Google series the Assistant only changes one day.
  const scope = selectedScope ?? action.scope ?? (managed && recurring ? 'this' : '');
  // New commitments go only to agendas that receive them: writable Google agendas or agendas created in the Life.
  const eligible = calendars.filter(calendar => calendar.id !== 'alarms' && (canCreateIn(calendar) || calendar.id === target?.entry.calendarId));
  const needsCalendar = action.kind === 'event' && (action.operation === 'create' || action.operation === 'edit' && !!action.changes?.calendar);
  const selected = needsCalendar ? preferredCalendar(eligible, action.changes?.calendar) : undefined;
  const approval: Approval = { calendarId: selected?.id, targetId: target?.entry.id, targetRevision: target?.revision,
    parentRevision: parentRead.value?.revision, scope: scope || undefined, occurrenceDay: target?.occurrenceDay, occurrenceKey: target?.occurrenceKey };
  let next = action.entry && { ...action.entry, calendarId: selected?.id ?? null };
  let issue: string | undefined;
  const home = target && calendars.find(calendar => calendar.id === target.entry.calendarId);
  if (target && action.operation === 'edit' && !waitingParent) {
    try {
      next = { ...previewEdit(action, target.entry, parent, approval, DateTime.local(), home), calendarId: selected?.id ?? target.entry.calendarId };
      approval.editSnapshot = JSON.stringify(next);
    } catch (error) {
      issue = errorMessage(error, 'Os dados desta alteração são inválidos.');
    }
  }
  if (target && managed && !waitingParent) {
    issue = googleOccurrenceBlock({ target: target.entry, series: parent ?? target.entry, calendar: home, scope: scope || undefined, changes: action.changes, detail: target.detail, draft: next }) ?? issue;
  }
  const asked = managed && !issue && target && !waitingParent ? guestsToAsk(target.detail, home, operation === 'edit' ? next : undefined) : [];
  const googleNote = !managed || issue || !target || waitingParent ? undefined
    : operation === 'delete' ? 'O evento deste dia sai também do Google Agenda. É preciso estar com internet.'
    : next && editReachesGoogle(target.detail, next, true) ? 'Vai ao Google Agenda depois que você aprovar.' : 'Fica só no Life. O Google Agenda não muda.';
  if (recurring && scope && scope !== 'all' && !canScopeOccurrence) issue = 'Peça novamente informando a data da ocorrência.';
  const reviewTarget = JSON.stringify([target && targetKey(target), target?.revision, parentRead.value?.revision, scope, selected?.id]);
  const edited = review?.target === reviewTarget ? review.edit : undefined;
  const draft = edited?.entry ?? next;
  const ready = !disabled && !issue &&
    (!needsTarget || !!target && !waitingParent && !parentRead.error && (!recurring || !!scope));
  // The editor of a proposal has no say over what Google keeps; asking again in the chat does.
  const canEdit = ready && !managed && !!draft && (action.operation === 'create' || action.operation === 'edit');
  const calendarId = edited ? edited.entry.calendarId : selected?.id;
  const enabled = ready && (!needsCalendar || eligible.some(calendar => calendar.id === calendarId));
  const proposed = useMemo(() => pending && operation !== 'view' && (draft || target && operation === 'delete')
    ? [proposedChange(operation, draft, target, recurring && scope === 'this')] : [], [JSON.stringify(draft), target, pending, operation, recurring, scope]);
  const alerts = useProposalAlerts(proposed, onlyItem, calendars, version)(0);
  const closeEditor = () => { Keyboard.dismiss(); setEditing(false); };

  if (!pending) {
    const entries = action.result?.entries ?? [];
    return <Card style={{ padding: 10, gap: 8 }}>
      <Txt bold size={14}>{action.result?.message ?? (action.state === 'denied' ? 'Ação negada.' : 'Ação confirmada.')}</Txt>
      {(showAll ? entries : entries.slice(0, 4)).map((entry, index) => <View key={`${entry.id}:${index}`} style={{ paddingBottom: 8, borderBottomWidth: 1, borderColor: t.border }}>
        <EntryDetails entry={entry} calendars={calendars} />
      </View>)}
      {entries.length > 4 && <Button title={showAll ? 'Mostrar menos' : 'Mostrar todos os resultados'} variant="secondary" onPress={() => setShowAll(value => !value)} />}
      {entries.length === 1 && action.operation !== 'view' && <Button title={action.kind === 'alarm' ? 'Ver despertadores' : 'Ver na agenda'}
        variant="secondary" onPress={() => viewEvent(entries[0])} />}
    </Card>;
  }

  return <Card style={{ padding: 10, gap: 8 }}>
    <Txt bold size={16}>{operationLabel[action.operation]} {categoryLabel[action.kind]}</Txt>
    {!!presentSelection(action.selector) && <Txt size={13} muted>{presentSelection(action.selector)}</Txt>}
    {action.operation === 'view' && <Txt size={13} muted>Os resultados aparecem nesta conversa depois da confirmação.</Txt>}
    {needsTarget && <>
      {!targets.value && !targets.error && <ActivityIndicator color={t.accent} />}
      {targets.value?.items.length ? <ChoiceField label="Escolher o registro"
        options={targets.value.items.map(item => ({ id: targetKey(item),
          label: `${item.entry.title} · ${dayText(item.day)} ${item.entry.allDay ? 'dia inteiro' : item.time}${item.calendar ? ` · ${item.calendar}` : ''}` }))}
        value={target ? targetKey(target) : ''} change={id => { updateReview(); setScope(undefined); setTargetId(id); }} /> : null}
      {targets.value?.items.length === 0 && <Txt muted>Nenhum registro encontrado. Peça novamente com outro nome ou data.</Txt>}
      {targets.value?.hasMore && <Txt muted size={12}>Muitos resultados. Você pode pedir novamente com um filtro mais específico.</Txt>}
      <ErrorLabel message={targets.error ?? parentRead.error} />
      <Button title="Atualizar resultados" variant="secondary" disabled={disabled} onPress={() => refresh(value => value + 1)} />
    </>}
    {recurring && <ChoiceField label="Quais eventos da série?" value={scope}
      options={recurringScopes.filter(item => managed ? item.id === 'this' : canScopeOccurrence || item.id === 'all').map(item => ({ ...item }))}
      change={value => { if (value) { updateReview(); setScope(value); } }} />}
    {recurring && !!scope && !issue && <Txt bold size={13}>{scopeText(scope, dayText(target.day))}</Txt>}

    {target && <View style={{ gap: 4 }}>
      <Txt size={12} muted>{action.operation === 'edit' ? 'Registro atual' : 'Registro a excluir'}</Txt>
      <EntryDetails entry={target.detail} calendars={calendars} brief />
    </View>}
    {draft && <View style={{ gap: 4 }}>
      <Txt size={12} muted>{edited ? 'Prévia editada' : action.operation === 'edit' ? 'Como vai ficar' : 'Prévia'}</Txt>
      <EntryDetails entry={draft} calendars={calendars} newRepeat={!!target && newRepeat(target.entry, draft)} />
    </View>}
    {canEdit && <Button title="Editar proposta" icon="pencil-outline" variant="secondary"
      onPress={() => { Keyboard.dismiss(); setEditing(true); }} />}
    {editing && canEdit && <ProposalEditor draft={draft} series={parent ?? target?.entry} keepImportedRepeat={edited?.keepImportedRepeat}
      calendars={eligible} existing={action.operation === 'edit'} occurrenceOnly={recurring && scope === 'this'}
      close={closeEditor} apply={edit => updateReview({ target: reviewTarget, edit, targetId, scope: selectedScope })} />}
    <ProposalAlerts alerts={asked.length ? [...alerts, `${people(asked.length)} no Google: o Life pergunta se envia e-mail.`] : alerts} />
    {!!googleNote && !issue && <Txt size={12} muted>{googleNote}</Txt>}
    <ErrorLabel message={issue} />
    {needsCalendar && !calendarId && <Txt muted size={13}>{eligible.length
      ? 'Escolha a agenda em Editar proposta.' : 'Crie uma agenda no Life para salvar o compromisso.'}</Txt>}
    <Button title={action.operation === 'view' ? 'Confirmar e visualizar' : action.operation === 'delete' ? recurring && scope === 'this' ? 'Excluir só este dia' : 'Confirmar exclusão' : 'Confirmar e salvar'}
      variant={action.operation === 'delete' ? 'danger' : 'primary'} disabled={!enabled} onPress={() => asked.length ? setAsking(true) : confirm({ ...approval, edited })} />
    {asking && <NotifyGuestsDialog deleting={operation === 'delete'} emails={asked} close={() => setAsking(false)}
      about={operation === 'delete' ? 'O evento deste dia sai do Google Agenda. É preciso estar com internet.' : 'O Google Agenda pode avisar os participantes sobre esta alteração.'}
      choose={notify => { setAsking(false); confirm({ ...approval, notify }); }} />}
    <Button title="Negar ação" variant="secondary" disabled={disabled} onPress={deny} />
  </Card>;
}

function ProposalEditor({ draft, series, keepImportedRepeat, calendars, existing, occurrenceOnly, close, apply }: {
  draft: Entry; series?: Entry; keepImportedRepeat?: boolean; calendars: Calendar[]; existing: boolean; occurrenceOnly: boolean;
  close: () => void; apply: (edit: ProposalEdit) => void;
}) {
  const t = useTheme();
  const { top } = useSafeAreaInsets();
  const { value: settings } = useLocalQuery('defaults', 0, loadDisplaySettings);
  const requestClose = () => { if (!editorBack.current?.()) close(); };
  return <ModalSurface layout="page" close={requestClose}>
    <SafeAreaView style={[s.screen, { backgroundColor: t.background }, onComputer && { width: '100%', maxWidth: 640, alignSelf: 'center' }]}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={s.screen}>
        <View style={{ padding: 12, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          <ModalHeading title="Editar proposta" icon="pencil-outline" close={requestClose} />
        </View>
        <EntryEditor original={draft} calendars={calendars} existing={existing} revision={0} close={close} defaults={creationDefaults(settings?.defaults)}
          proposal={{ apply, series, occurrenceOnly, keepImportedRepeat }} />
      </KeyboardAvoidingView>
    </SafeAreaView>
  </ModalSurface>;
}
