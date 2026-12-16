import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, DateField, DurationWheels, ErrorLabel, ModalCard, TimeField, Txt, s, useTheme } from '../ui';
import type { AlarmActions } from './alarmActions';
import { alarms, wasDispensed } from './alarms';
import { bulkPostponeMoves, postponedLabel, postponeTarget } from './postpone';
import { waitingRing, type AlarmCardState } from './alarmList';
import { alarmDuration } from './alarmLabels';

/** The longest postponement, in minutes, as on the alarm screen. */
const maxPostpone = 12 * 60;

/** The ring to postpone. `waiting`: the alarm is snoozed or already postponed. */
type PostponedAlarm = { title: string; source: string; at: number; waiting: boolean; postponedFrom?: number };

/**
 * Postpones the next ring of one alarm, snoozed or not, by hours and minutes chosen on wheels. No other one moves.
 * An alarm already postponed opens with its current length: the length still counts from its own time.
 */
export function PostponeDialog({ title, source, at, waiting, postponedFrom, apply, undo, close }: PostponedAlarm & {
  apply: AlarmActions['postpone'];
  /** Cancels the postponement, offered while the alarm's own time is still ahead. */
  undo?: () => Promise<void>;
  close: () => void;
}) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const base = postponedFrom ?? at;
  const current = Math.round((at - base) / 60_000);
  const now = DateTime.local();
  // Never to a time already past.
  const min = Math.max(1, Math.floor((+now - base) / 60_000) + 1);
  const [minutes, setMinutes] = useState(() => Math.max(min, current || 30));
  const ring = (minutes: number) => postponedLabel(base, minutes, now);
  const run = async (job: () => Promise<unknown>, failure: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await job(); close(); } catch { setError(failure); } finally { setBusy(false); }
  };
  const postpone = (minutes: number) => minutes === current ? close() : void run(() => apply([{ source, at, waiting, minutes: minutes - current }]),
    'Não foi possível adiar. O despertador pode já ter tocado, ou o novo horário já passou ou cai em uma pausa.');
  return <ModalCard title="Adiar despertador" icon="alarm-outline" close={close}>
    <Txt muted>{postponedFrom === undefined ? `${title} · só o próximo toque muda.`
      : `${title} · adiado de ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')} para ${DateTime.fromMillis(at).toFormat('HH:mm')}.`}</Txt>
    <Txt size={15} color={t.accent} bold>{`Toca ${ring(minutes)}`}</Txt>
    <DurationWheels value={minutes} min={min} max={maxPostpone} change={setMinutes} />
    <Button title={minutes === current ? 'Manter' : `Adiar ${alarmDuration(minutes)}`} icon="time-outline" busy={busy} onPress={() => postpone(minutes)} />
    {undo && postponedFrom !== undefined && postponedFrom > +now && <Button title={`Voltar para ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')}`} variant="secondary"
      icon="arrow-undo-outline" disabled={busy} onPress={() => void run(undo, 'Não foi possível cancelar o adiamento.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The "Adiar" button of an alarm's own screen. */
export function PostponeButton({ apply, ...alarm }: PostponedAlarm & { apply: AlarmActions['postpone'] }) {
  const [open, setOpen] = useState(false);
  if (!alarms || wasDispensed(alarm.source, alarm.at)) return null;
  return <>
    <Button title="Adiar" icon="time-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <PostponeDialog {...alarm} apply={apply} close={() => setOpen(false)} />}
  </>;
}

/**
 * Postpones several alarms together: all by the same length, each from its own time, or all to the same time.
 * Only those switched on move; `total` counts the selection, to tell about the others.
 */
export function BulkPostponeDialog({ cards, total, apply, close, done }: {
  cards: AlarmCardState[]; total: number; apply: AlarmActions['postpone']; close: () => void; done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [each, setEach] = useState(30);
  const now = DateTime.local();
  const rings = cards.map(card => waitingRing(card) ?? +now);
  // Starts half an hour after the last of them, on a round five minutes, so every one of them moves.
  const [when, setWhen] = useState(() => DateTime.fromMillis(Math.ceil((Math.max(...rings) + 30 * 60_000) / 300_000) * 300_000));
  const target = +when;
  const toTime = bulkPostponeMoves(cards, { at: target });
  const targetLabel = postponedLabel(target, 0, now);
  const run = async (how: { minutes: number } | { at: number }) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    const { moves, skipped } = bulkPostponeMoves(cards, how);
    try {
      // The ones that already ring at the chosen time or later are told on this screen.
      await apply(moves, 'at' in how ? 0 : skipped);
      done(); close();
    } catch { setError('Não foi possível adiar. Os despertadores podem já ter tocado, ou o novo horário cai em uma pausa.'); } finally { setBusy(false); }
  };
  const others = total - cards.length;
  return <ModalCard title="Adiar despertadores" icon="time-outline" close={close}>
    <Txt muted>{`Só o próximo toque ${cards.length === 1 ? 'do despertador' : `de cada um dos ${cards.length} despertadores`} muda.`
      + (others ? ` ${others === 1 ? 'O outro está desligado e fica como está' : `Os outros ${others} estão desligados e ficam como estão`}.` : '')}</Txt>
    <Txt bold size={13}>Adiar cada um por</Txt>
    <DurationWheels value={each} min={1} max={maxPostpone} change={setEach} />
    <Button title={`Adiar cada um por ${alarmDuration(each)}`} icon="time-outline" variant="secondary" disabled={busy} onPress={() => void run({ minutes: each })} />
    <Txt bold size={13}>Adiar todos para</Txt>
    <View style={s.row}>
      <DateField label="Dia" value={when.toFormat('yyyy-MM-dd')} change={day => setWhen(DateTime.fromISO(`${day}T${when.toFormat('HH:mm')}`))} />
      <TimeField label="Horário" value={when.toFormat('HH:mm')} change={time => setWhen(postponeTarget(when.toFormat('yyyy-MM-dd'), time, rings))} />
    </View>
    {toTime.skipped > 0 && <Txt muted size={12}>{toTime.skipped === 1 ? '1 já toca' : `${toTime.skipped} já tocam`} nesse horário ou depois e {toTime.skipped === 1 ? 'fica' : 'ficam'} como {toTime.skipped === 1 ? 'está' : 'estão'}.</Txt>}
    <Button title={`Adiar todos para ${targetLabel.replace(/^às /, '')}`} icon="time-outline" busy={busy} disabled={!toTime.moves.length}
      onPress={() => void run({ at: target })} />
    <ErrorLabel message={error} />
  </ModalCard>;
}
