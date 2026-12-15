import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { alarms, wasDispensed } from './alarms';
import { postponeChoices, postponedLabel } from './alarmList';
import { alarmDuration } from './AlarmSettings';
import { Button, DurationField, ErrorLabel, ModalCard, Txt, s } from './ui';

/**
 * Postpones the next ring of one alarm, or every snooze together. A tap on a length already applies it.
 * An alarm already postponed opens with its current choice marked: the lengths still count from its own time.
 */
export function PostponeDialog({ title, source, at, snoozed, postponedFrom, undo, close, done }: {
  title: string; source: string; at: number;
  /** A common snooze: all of them return together, so all of them move. */
  snoozed: boolean;
  postponedFrom?: number;
  /** Cancels the postponement, offered while the alarm's own time is still ahead. */
  undo?: () => Promise<void>;
  close: () => void; done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const base = postponedFrom ?? at;
  const current = Math.round((at - base) / 60_000);
  const now = DateTime.local();
  const ring = (minutes: number) => postponedLabel(base, minutes, now);
  const run = async (job: () => Promise<unknown>, failure: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await job(); done(); close(); } catch { setError(failure); } finally { setBusy(false); }
  };
  const postpone = (minutes: number) => minutes === current ? close() : void run(async () => {
    if (!await alarms?.postponeAlarm?.(source, at, minutes - current)) throw new Error();
  }, 'Não foi possível adiar. O despertador pode já ter tocado, ou o novo horário já passou ou cai em uma pausa.');
  return <ModalCard title="Adiar despertador" icon="alarm-outline" close={close}>
    <Txt muted>{snoozed ? 'Todos os despertadores em soneca voltam juntos, mais tarde.' : postponedFrom === undefined ? `${title} · só o próximo toque muda.`
      : `${title} · adiado de ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')} para ${DateTime.fromMillis(at).toFormat('HH:mm')}.`}</Txt>
    <View style={s.wrap}>
      {postponeChoices.filter(minutes => base + minutes * 60_000 > +now).map(minutes => <Button key={minutes} variant={minutes === current ? 'primary' : 'secondary'} disabled={busy} style={{ flexGrow: 1, flexBasis: '45%' }}
        title={`+${alarmDuration(minutes)} · ${ring(minutes)}`} onPress={() => postpone(minutes)} />)}
    </View>
    <DurationField label="Outro tempo" value={current || 90} min={1} max={12 * 60} displayText="Escolher"
      preview={minutes => `Toca ${ring(minutes)}`} change={postpone} />
    {undo && postponedFrom !== undefined && postponedFrom > +now && <Button title={`Voltar para ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')}`} variant="secondary"
      icon="arrow-undo-outline" disabled={busy} onPress={() => void run(undo, 'Não foi possível cancelar o adiamento.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The "Adiar" button of an alarm's own screen, only while its next ring is near. */
export function PostponeButton({ done, ...alarm }: { title: string; source: string; at: number; snoozed: boolean; postponedFrom?: number; done: () => void }) {
  const [open, setOpen] = useState(false);
  if (!alarms?.postponeAlarm || wasDispensed(alarm.source, alarm.at)) return null;
  return <>
    <Button title="Adiar" icon="time-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <PostponeDialog {...alarm} close={() => setOpen(false)} done={done} />}
  </>;
}
