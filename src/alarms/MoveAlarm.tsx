import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, DateField, ErrorLabel, ModalCard, TimeField, Txt, s } from '../ui';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { wasDispensed } from '../../core/alarms/alarms';
import { alarms } from '../phone/alarms';
import { waitingRing, type AlarmCardState } from '../../core/alarms/alarmList';
import { moveTarget, ringLabel, ringMoves, type RingMove } from '../../core/alarms/move';

/** Runs the job of a dialog once and closes it, or says on it what went wrong. */
export function useDialogJob(close: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (job: () => Promise<unknown>, failure: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await job(); close(); } catch { setError(failure); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

/** The choice of the day and time, earlier or later than the current ring, which is where it starts. */
function MoveDialog({ title, text, from, movesTo, several, whyNot, apply, undo, close }: {
  title: string; text: string; from: number; movesTo: (to: number) => RingMove[]; several?: boolean;
  /** Why it cannot go to this time, if it cannot. */
  whyNot?: (to: number, now: DateTime) => string | undefined;
  apply: AlarmActions['move'];
  /** Cancels the move, offered while the alarm's own time, `at`, is still ahead. */
  undo?: { at: number; run: () => Promise<void> };
  close: () => void;
}) {
  const { busy, error, run } = useDialogJob(close);
  const now = DateTime.local();
  const [when, setWhen] = useState(() => DateTime.fromMillis(from).startOf('minute'));
  const moves = movesTo(+when);
  const past = +when <= +now;
  const refused = past ? 'Escolha um horário que ainda não passou.' : whyNot?.(+when, now);
  return <ModalCard title={title} icon="alarm-outline" close={close}>
    <Txt muted>{text}</Txt>
    <View style={s.row}>
      <DateField label="Dia" value={when.toFormat('yyyy-MM-dd')} change={day => setWhen(DateTime.fromISO(`${day}T${when.toFormat('HH:mm')}`))} />
      <TimeField label="Novo horário" value={when.toFormat('HH:mm')} change={time => setWhen(moveTarget(when.toFormat('yyyy-MM-dd'), time, now))} />
    </View>
    {refused && <Txt muted size={12}>{refused}</Txt>}
    <Button title={`Deslocar ${several ? 'todos ' : ''}para ${ringLabel(+when, now)}`} icon="time-outline" busy={busy} disabled={!!refused || !moves.length}
      onPress={() => void run(() => apply(moves), `Não foi possível deslocar. ${several ? 'Os despertadores podem já ter tocado' : 'O despertador pode já ter tocado'}, o novo horário cai em uma pausa, ou o toque está a mais de um mês.`)} />
    {undo && undo.at > +now && <Button title={`Voltar para ${ringLabel(undo.at, now)}`} variant="secondary" icon="arrow-undo-outline" disabled={busy}
      onPress={() => void run(undo.run, 'Não foi possível voltar ao horário normal.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The ring to move. `waiting`: the alarm is snoozed or already moved, then from `postponedFrom`. */
type MovableAlarm = { title: string; source: string; at: number; waiting: boolean; postponedFrom?: number };

/** Moves the next ring of one alarm to another time. No other one moves and the repetition stays as it is. */
export function MoveAlarmDialog({ title, source, at, waiting, postponedFrom, whyNot, apply, undo, close }: MovableAlarm & {
  whyNot?: (to: number, now: DateTime) => string | undefined; apply: AlarmActions['move']; undo?: () => Promise<void>; close: () => void;
}) {
  const now = DateTime.local();
  return <MoveDialog title="Deslocar despertador" from={at} whyNot={whyNot} apply={apply} close={close}
    text={postponedFrom === undefined ? `${title} · só o próximo toque muda.`
      : `${title} · deslocado de ${ringLabel(postponedFrom, now)} para ${ringLabel(at, now)}.`}
    movesTo={to => to === at ? [] : [{ source, at, to, waiting }]}
    undo={undo && postponedFrom !== undefined ? { at: postponedFrom, run: undo } : undefined} />;
}

/** Moves several alarms to the same time. Only those switched on move; `total` counts the selection, to tell about the others. */
export function BulkMoveDialog({ cards, total, apply, close }: {
  cards: AlarmCardState[]; total: number; apply: AlarmActions['move']; close: () => void;
}) {
  const others = total - cards.length;
  return <MoveDialog title="Deslocar despertadores" several={cards.length > 1} apply={apply} close={close}
    from={Math.min(...cards.map(card => waitingRing(card)!))} movesTo={to => ringMoves(cards, to)}
    text={`Só o próximo toque ${cards.length === 1 ? 'do despertador' : `de cada um dos ${cards.length} despertadores`} muda.`
      + (others ? ` ${others === 1 ? 'O outro está desligado e fica como está' : `Os outros ${others} estão desligados e ficam como estão`}.` : '')} />;
}

/** The "Deslocar" button of an alarm's own screen. */
export function MoveButton({ apply, ...alarm }: MovableAlarm & { apply: AlarmActions['move'] }) {
  const [open, setOpen] = useState(false);
  if (!alarms || wasDispensed(alarm.source, alarm.at)) return null;
  return <>
    <Button title="Deslocar" icon="time-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <MoveAlarmDialog {...alarm} apply={apply} close={() => setOpen(false)} />}
  </>;
}
