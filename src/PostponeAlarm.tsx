import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { alarms, wasDispensed } from './alarms';
import { bulkPostponeMoves, nextClockTime, postponeChoices, postponedLabel, type AlarmCardState } from './alarmList';
import { alarmDuration } from './AlarmSettings';
import { Button, DurationField, ErrorLabel, ModalCard, TimeField, Txt, s } from './ui';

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

/**
 * Postpones several alarms together: all by the same length, each from its own time, or all to the same time.
 * Only those ringing soon or waiting in a snooze move; `total` counts the selection, to tell about the others.
 */
export function BulkPostponeDialog({ cards, total, close, done }: {
  cards: AlarmCardState[]; total: number; close: () => void; done: (moved: number, failed: number) => void;
}) {
  const [busy, setBusy] = useState(false);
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
      try { if (await alarms?.postponeAlarm?.(move.source, move.at, move.minutes)) moved++; } catch { /* counted below */ }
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
    <View style={s.wrap}>
      {postponeChoices.map(minutes => <Button key={minutes} variant="secondary" disabled={busy} style={{ flexGrow: 1, flexBasis: '30%' }}
        title={`+${alarmDuration(minutes)}`} onPress={() => void run({ minutes })} />)}
    </View>
    <DurationField label="Outro tempo" value={90} min={1} max={12 * 60} displayText="Escolher" change={minutes => void run({ minutes })} />
    <Txt bold size={13}>Adiar todos para</Txt>
    <View style={s.row}><TimeField label="Horário" value={time} change={setTime} /></View>
    {toTime.skipped > 0 && <Txt muted size={12}>{toTime.skipped === 1 ? '1 já toca' : `${toTime.skipped} já tocam`} nesse horário ou depois e {toTime.skipped === 1 ? 'fica' : 'ficam'} como {toTime.skipped === 1 ? 'está' : 'estão'}.</Txt>}
    <Button title={`Adiar todos para ${targetLabel.replace(/^às /, '')}`} icon="time-outline" busy={busy} disabled={!toTime.moves.length}
      onPress={() => void run({ at: target })} />
  </ModalCard>;
}
