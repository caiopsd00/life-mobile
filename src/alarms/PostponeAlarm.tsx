import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, DurationWheels, ErrorLabel, ModalCard, TimeField, Txt, s, useTheme } from '../ui';
import { alarms, wasDispensed } from './alarms';
import { bulkPostponeMoves, nextClockTime, postponedLabel } from './postpone';
import type { AlarmCardState } from './alarmList';
import { alarmDuration } from './alarmLabels';

/** The longest postponement, in minutes, as on the alarm screen. */
const maxPostpone = 12 * 60;

/**
 * Postpones the next ring of one alarm, or the snoozes that return with it, by hours and minutes chosen on wheels.
 * An alarm already postponed opens with its current length: the length still counts from its own time.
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
    try { await job(); done(); close(); } catch { setError(failure); } finally { setBusy(false); }
  };
  const postpone = (minutes: number) => minutes === current ? close() : void run(async () => {
    if (!await alarms?.postponeAlarm(source, at, minutes - current)) throw new Error();
  }, 'Não foi possível adiar. O despertador pode já ter tocado, ou o novo horário já passou ou cai em uma pausa.');
  return <ModalCard title="Adiar despertador" icon="alarm-outline" close={close}>
    <Txt muted>{snoozed ? 'Os despertadores em soneca que voltam junto com este vão juntos, mais tarde.' : postponedFrom === undefined ? `${title} · só o próximo toque muda.`
      : `${title} · adiado de ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')} para ${DateTime.fromMillis(at).toFormat('HH:mm')}.`}</Txt>
    <Txt size={15} color={t.accent} bold>{`Toca ${ring(minutes)}`}</Txt>
    <DurationWheels value={minutes} min={min} max={maxPostpone} change={setMinutes} />
    <Button title={minutes === current ? 'Manter' : `Adiar ${alarmDuration(minutes)}`} icon="time-outline" busy={busy} onPress={() => postpone(minutes)} />
    {undo && postponedFrom !== undefined && postponedFrom > +now && <Button title={`Voltar para ${DateTime.fromMillis(postponedFrom).toFormat('HH:mm')}`} variant="secondary"
      icon="arrow-undo-outline" disabled={busy} onPress={() => void run(undo, 'Não foi possível cancelar o adiamento.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The "Adiar" button of an alarm's own screen, only while its next ring is near. */
export function PostponeButton({ done, ...alarm }: { title: string; source: string; at: number; snoozed: boolean; postponedFrom?: number; done: () => void }) {
  const [open, setOpen] = useState(false);
  if (!alarms || wasDispensed(alarm.source, alarm.at)) return null;
  return <>
    <Button title="Adiar" icon="time-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <PostponeDialog {...alarm} close={() => setOpen(false)} done={done} />}
  </>;
}

/**
 * Postpones several alarms together: all by the same length, each from its own time, or all to the same time.
 * Only those ringing soon or waiting in a snooze move; `total` counts the selection, to tell about the others.
 */
export function BulkPostponeDialog({ cards, total, close, done }: {
  cards: AlarmCardState[]; total: number; close: () => void; done: (moved: number, failed: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [each, setEach] = useState(30);
  const now = DateTime.local();
  const latest = Math.max(...cards.map(card => card.snoozedUntil ?? card.nextAt ?? +now));
  // Starts half an hour after the last of them, on a round five minutes, so every one of them moves.
  const [time, setTime] = useState(() => DateTime.fromMillis(Math.ceil((latest + 30 * 60_000) / 300_000) * 300_000).toFormat('HH:mm'));
  const target = nextClockTime(time, now);
  const toTime = bulkPostponeMoves(cards, { at: target });
  const targetLabel = postponedLabel(target, 0, now);
  const run = async (how: { minutes: number } | { at: number }) => {
    if (busy) return;
    setBusy(true);
    const { moves, skipped } = bulkPostponeMoves(cards, how);
    let moved = 0;
    for (const move of moves) {
      try { if (await alarms?.postponeAlarm(move.source, move.at, move.minutes)) moved++; } catch { /* counted below */ }
    }
    setBusy(false);
    done(moved, moves.length - moved + ('at' in how ? 0 : skipped));
    close();
  };
  const others = total - cards.length;
  return <ModalCard title="Adiar despertadores" icon="time-outline" close={close}>
    <Txt muted>{`${cards.length === 1 ? '1 despertador toca' : `${cards.length} despertadores tocam`} em breve ou ${cards.length === 1 ? 'está' : 'estão'} em soneca; só o próximo toque muda.`
      + (others ? ` ${others === 1 ? 'O outro não toca' : `Os outros ${others} não tocam`} nas próximas 12 horas e ${others === 1 ? 'fica' : 'ficam'} como ${others === 1 ? 'está' : 'estão'}.` : '')}</Txt>
    <Txt bold size={13}>Adiar cada um por</Txt>
    <DurationWheels value={each} min={1} max={maxPostpone} change={setEach} />
    <Button title={`Adiar cada um por ${alarmDuration(each)}`} icon="time-outline" variant="secondary" disabled={busy} onPress={() => void run({ minutes: each })} />
    <Txt bold size={13}>Adiar todos para</Txt>
    <View style={s.row}><TimeField label="Horário" value={time} change={setTime} /></View>
    {toTime.skipped > 0 && <Txt muted size={12}>{toTime.skipped === 1 ? '1 já toca' : `${toTime.skipped} já tocam`} nesse horário ou depois e {toTime.skipped === 1 ? 'fica' : 'ficam'} como {toTime.skipped === 1 ? 'está' : 'estão'}.</Txt>}
    <Button title={`Adiar todos para ${targetLabel.replace(/^às /, '')}`} icon="time-outline" busy={busy} disabled={!toTime.moves.length}
      onPress={() => void run({ at: target })} />
  </ModalCard>;
}
