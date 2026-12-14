import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { alarms } from './alarms';
import { postponeChoices, postponedLabel } from './alarmList';
import { alarmDuration } from './AlarmSettings';
import { Button, DurationField, ErrorLabel, ModalCard, Txt, s } from './ui';

/** Postpones the next ring of one alarm, or every snooze together. A tap on a length already applies it. */
export function PostponeDialog({ title, source, at, snoozed, close, done }: {
  title: string; source: string; at: number;
  /** A common snooze: all of them return together, so all of them move. */
  snoozed: boolean;
  close: () => void; done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ring = (minutes: number) => postponedLabel(at, minutes, DateTime.local());
  const postpone = async (minutes: number) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      if (!await alarms?.postponeAlarm?.(source, at, minutes)) throw new Error();
      done(); close();
    } catch { setError('Não foi possível adiar. O despertador pode já ter tocado, ou o novo horário cai em uma pausa.'); } finally { setBusy(false); }
  };
  return <ModalCard title="Adiar despertador" icon="alarm-outline" close={close}>
    <Txt muted>{snoozed ? 'Todos os despertadores em soneca voltam juntos, mais tarde.' : `${title} · só o próximo toque muda.`}</Txt>
    <View style={s.wrap}>
      {postponeChoices.map(minutes => <Button key={minutes} variant="secondary" disabled={busy} style={{ flexGrow: 1, flexBasis: '45%' }}
        title={`+${alarmDuration(minutes)} · ${ring(minutes)}`} onPress={() => void postpone(minutes)} />)}
    </View>
    <DurationField label="Outro tempo" value={90} min={1} max={12 * 60} displayText="Escolher"
      preview={minutes => `Toca ${ring(minutes)}`} change={minutes => void postpone(minutes)} />
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The "Adiar" button of an alarm's own screen, only while its next ring is near. */
export function PostponeButton({ done, ...alarm }: { title: string; source: string; at: number; snoozed: boolean; done: () => void }) {
  const [open, setOpen] = useState(false);
  if (!alarms?.postponeAlarm) return null;
  return <>
    <Button title="Adiar" icon="time-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <PostponeDialog {...alarm} close={() => setOpen(false)} done={done} />}
  </>;
}
