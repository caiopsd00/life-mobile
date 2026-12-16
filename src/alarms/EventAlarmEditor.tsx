import { DateTime } from 'luxon';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useUnsavedChanges } from '../editor/editorBack';
import { alarmSource, alarmTitle, eventAlarms, nextAlarmFiring, validateAlarmSettings, type Calendar, type Entry, type EventAlarm } from '../model';
import { errorMessage } from '../shared/text';
import { Button, ConfirmDialog, FormActions, SettingRow, SettingsGroup, Txt, s, useTheme } from '../ui';
import { AlarmControls } from './AlarmSettings';
import { nextRingLabel, repeatLabel } from './alarmLabels';
import type { AlarmActions } from './alarmActions';
import { saveEventAlarm } from './alarmEdits';
import { pendingSnooze } from './alarms';
import { MoveButton } from './MoveAlarm';
import { RingAgainButton } from './RingAgain';

/** One alarm of a commitment, edited like a clock alarm; the commitment itself opens from its link. */
export function EventAlarmEditor({ entry, alarm: saved, calendar, save, rings, remove, openEvent, close }: {
  entry: Entry; alarm: EventAlarm; calendar?: Calendar;
  save: (entry: Entry) => Promise<void>; rings: Pick<AlarmActions, 'move' | 'ringAgain'>; remove: () => Promise<void>; openEvent: (day?: string) => void; close: () => void;
}) {
  const t = useTheme();
  // Until the first change, the screen follows the saved alarm, which the commitment may have just changed.
  const [edited, setEdited] = useState<EventAlarm>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const alarm = edited ?? saved;
  const draft = saveEventAlarm(entry, alarm);
  const { leave, ask, dialog } = useUnsavedChanges({ saving: busy, close, what: 'despertador',
    changed: () => !!edited && JSON.stringify(edited) !== JSON.stringify(saved) });
  const now = DateTime.local();
  const next = nextAlarmFiring(draft, now, eventAlarms(draft).find(item => item.id === alarm.id));
  // Until edited, a snoozed alarm says when it rings again.
  const source = alarmSource(entry, alarm);
  const snooze = edited ? undefined : pendingSnooze(source);
  const ring = snooze?.at ?? next?.at;
  const at = ring === undefined ? undefined : DateTime.fromMillis(ring);
  const run = async (job: () => Promise<void>, failure: string) => {
    setBusy(true); setError(undefined);
    try { await job(); leave(); } catch (error) { setError(errorMessage(error, failure)); } finally { setBusy(false); }
  };
  const submit = () => {
    const invalid = validateAlarmSettings(alarm);
    if (invalid) { setError(invalid); return; }
    void run(() => save(draft), 'Não foi possível salvar o despertador.');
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
        <Txt bold>{at ? `${snooze ? snooze.postponedFrom ? 'Deslocado · ' : 'Em soneca · ' : ''}${nextRingLabel(at, now)}` : 'Sem disparo previsto'}</Txt>
        <Txt muted size={13}>{repeatLabel(entry)}</Txt>
        {!edited && ring !== undefined && (snooze || entry.enabled && saved.alarmEnabled !== false) &&
          <MoveButton title={alarmTitle(entry, alarm)} source={source} at={ring}
            waiting={!!snooze} postponedFrom={snooze?.postponedFrom} apply={rings.move} />}
        {!edited && !snooze && <RingAgainButton entry={entry} alarm={saved} apply={rings.ringAgain} />}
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
    {confirmRemoval && <ConfirmDialog title="Excluir este despertador?" description="O compromisso continua na agenda, sem este despertador."
      confirmLabel="Excluir" danger icon="trash-outline" close={() => setConfirmRemoval(false)}
      confirm={() => void run(remove, 'Não foi possível excluir o despertador.')} />}
  </View>;
}
