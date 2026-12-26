import { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useUnsavedChanges } from '../editor/editorBack';
import { alarmSource, alarmTitle, eventAlarms, nextAlarmFiring, repeats, validateAlarmSettings, type Calendar, type Entry, type EventAlarm } from '../../core/model';
import { errorMessage } from '../../core/shared/text';
import { Button, ConfirmDialog, FormActions, SettingRow, SettingsGroup, Txt, s, useTheme } from '../ui';
import { AlarmControls } from './AlarmSettings';
import { nextRingLabel, offLabel, repeatLabel } from '../../core/alarms/alarmLabels';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { alarmChanges, editAlarm, ringIfOn } from '../../core/alarms/alarmEdits';
import { pendingSnooze } from '../../core/alarms/alarms';
import { MoveButton } from './MoveAlarm';
import { RingAgainButton } from './RingAgain';

/** One alarm of a commitment, edited like a clock alarm; the commitment itself opens from its link. */
export function EventAlarmEditor({ entry, parent, alarm: saved, calendar, actions, openEvent, resumed, keep, close }: {
  entry: Entry;
  /** The series, when the commitment is a day kept apart from it. */
  parent?: Entry;
  alarm: EventAlarm; calendar?: Calendar; actions: AlarmActions; openEvent: (day?: string) => void; close: () => void;
  /** What was left unsaved when Android closed the app, to go on from it; `keep` is told what there is to go on from. */
  resumed?: EventAlarm; keep?: (edited?: EventAlarm) => void;
}) {
  const t = useTheme();
  // Until the first change, the screen follows the saved alarm, which the commitment may have just changed.
  const [edited, setEdited] = useState<EventAlarm | undefined>(resumed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const alarm = edited ?? saved;
  const inSeries = !!parent || repeats(entry);
  const changes = alarmChanges(saved, alarm);
  const changed = () => Object.keys(changes).length > 0;
  const keeper = useRef(keep);
  keeper.current = keep;
  useEffect(() => { keeper.current?.(edited && changed() ? edited : undefined); }, [edited]);
  useEffect(() => () => keeper.current?.(), []);
  const draft = changed() ? editAlarm(entry, saved, changes) : entry;
  const { leave, ask, dialog } = useUnsavedChanges({ saving: busy, close, what: 'despertador', changed });
  const now = DateTime.local();
  // Until edited, a snoozed alarm says when it rings again, and one that is off, when it would ring.
  const source = alarmSource(entry, alarm);
  const snooze = edited ? undefined : pendingSnooze(source);
  const off = !changed() && !snooze && !(entry.enabled && saved.alarmEnabled !== false);
  const next = off ? ringIfOn(entry, saved, now) : nextAlarmFiring(draft, now, eventAlarms(draft).find(item => item.id === alarm.id));
  const ring = snooze?.at ?? next?.at;
  const at = ring === undefined ? undefined : DateTime.fromMillis(ring);
  const run = async (job: () => Promise<void>, failure: string) => {
    setBusy(true); setError(undefined);
    try { await job(); leave(); } catch (error) { setError(errorMessage(error, failure)); } finally { setBusy(false); }
  };
  const submit = () => {
    // Opened and saved as it was, it stays as it was, also off.
    if (!changed()) { leave(); return; }
    const invalid = validateAlarmSettings(alarm);
    if (invalid) { setError(invalid); return; }
    void run(() => actions.edit([{ entry, alarm: saved }], (record, item) => editAlarm(record, item, changes)), 'Não foi possível salvar o despertador.');
  };
  const openLink = () => {
    const show = () => openEvent(next?.day);
    if (!ask(show)) show();
  };
  const day = next?.day ?? entry.startDay;
  const when = [DateTime.fromISO(day).setLocale('pt-BR').toFormat('ccc, dd/MM'), entry.allDay ? 'dia inteiro' : entry.startTime,
    calendar?.name].filter(Boolean).join(' · ');
  return <View style={s.screen}>
    <ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
      <View style={{ alignItems: 'center', gap: 2, paddingVertical: 10 }}>
        {at && <Text style={{ fontSize: 58, lineHeight: 68, fontWeight: '700', color: t.text }}>{at.toFormat('HH:mm')}</Text>}
        <Txt bold>{off ? offLabel(ring, now) : at ? `${snooze ? snooze.postponedFrom ? 'Deslocado · ' : 'Em soneca · ' : ''}${nextRingLabel(at, now)}` : 'Sem disparo previsto'}</Txt>
        <Txt muted size={13}>{repeatLabel(parent ?? entry)}{inSeries ? ' · vale para a série toda' : ''}</Txt>
        {!edited && ring !== undefined && (snooze || entry.enabled && saved.alarmEnabled !== false) &&
          <MoveButton title={alarmTitle(entry, alarm)} source={source} at={ring}
            waiting={!!snooze} postponedFrom={snooze?.postponedFrom} apply={actions.move} />}
        {!edited && !snooze && <RingAgainButton entry={entry} alarm={saved} apply={actions.ringAgain} />}
      </View>
      <SettingsGroup title="Compromisso">
        <SettingRow icon="calendar-outline" label={entry.title} hint={when} onPress={openLink}
          accessibilityLabel={`Abrir o compromisso ${entry.title}`} />
      </SettingsGroup>
      <AlarmControls entry={entry} alarm={alarm} change={setEdited} />
    </ScrollView>
    <FormActions error={error}><View style={s.wrap}>
      <Button variant="danger" title="Excluir" disabled={busy} onPress={() => setConfirmRemoval(true)} />
      <Button title="Salvar" icon="checkmark" busy={busy} style={{ flexGrow: 1 }} onPress={submit} />
    </View></FormActions>
    {dialog}
    {confirmRemoval && <ConfirmDialog title="Excluir este despertador?" description={inSeries ? 'Ele sai de todos os dias da série. Os compromissos continuam na agenda.' : 'O compromisso continua na agenda, sem este despertador.'}
      confirmLabel="Excluir" danger icon="trash-outline" close={() => setConfirmRemoval(false)}
      confirm={() => void run(() => actions.remove([{ entry, alarm: saved }]), 'Não foi possível excluir o despertador.')} />}
  </View>;
}
