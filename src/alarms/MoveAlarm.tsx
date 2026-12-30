import { DateTime } from 'luxon';
import { useState } from 'react';
import { Vibration, View } from 'react-native';
import { Button, DateField, ErrorLabel, Icon, ModalCard, TimeField, Txt, s, useTheme } from '../ui';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { wasDispensed } from '../../core/alarms/alarms';
import { alarms } from '../phone/alarms';
import { waitingRing, type AlarmCardState } from '../../core/alarms/alarmList';
import { moveTarget, ringLabel, ringMoves, type RingMove } from '../../core/alarms/move';
import { urgentMoves, type UrgentMove, whyNotMoveAll } from '../../core/alarms/panelAlarms';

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

/** Says that an alarm of the panel, which calls for a guest, is among the ones to move. */
function UrgentStrip({ text }: { text: string }) {
  const t = useTheme();
  return <View style={[s.row, { gap: 10, borderRadius: 12, borderWidth: 1, borderColor: t.danger, backgroundColor: `${t.danger}22`, paddingHorizontal: 12, paddingVertical: 10 }]}>
    <Icon name="warning" size={20} color={t.danger} />
    <View style={{ flex: 1 }}><Txt bold size={13} color={t.danger}>{text}</Txt></View>
  </View>;
}

/** The step before several alarms go to another time with an urgent one among them: which it is, and until when it stays quiet. */
function UrgentAlert({ urgent, now, busy, error, moveAll, keep, back }: {
  urgent: UrgentMove[]; now: DateTime; busy: boolean; error?: string; moveAll: () => void;
  /** Moves only the others, if there are any. */
  keep?: () => void; back: () => void;
}) {
  const t = useTheme();
  return <>
    <View accessibilityRole="alert" style={{ alignItems: 'center', gap: 10, borderRadius: 16, borderWidth: 2, borderColor: t.danger, backgroundColor: `${t.danger}22`, padding: 18 }}>
      <Icon name="warning" size={64} color={t.danger} />
      <Txt bold size={19} color={t.danger}>{urgent.length === 1 ? 'Este é urgente e vai ficar sem tocar' : `Estes ${urgent.length} são urgentes e vão ficar sem tocar`}</Txt>
      {urgent.map(({ source, title, at, to }) => <View key={source} style={{ alignSelf: 'stretch', gap: 2 }}>
        <Txt bold size={16}>{title}</Txt>
        <Txt muted>Agora toca {ringLabel(at, now)}. Vai ficar quieto até {ringLabel(to, now)}.</Txt>
      </View>)}
    </View>
    <Button title="Deslocar mesmo assim" variant="danger" icon="warning-outline" busy={busy} onPress={moveAll} />
    {keep && <Button title={urgent.length === 1 ? 'Deixar o urgente como está' : 'Deixar os urgentes como estão'} disabled={busy} onPress={keep} />}
    <Button title="Voltar" variant="secondary" disabled={busy} onPress={back} />
    <ErrorLabel message={error} />
  </>;
}

/** The choice of the day and time, earlier or later than the current ring, which is where it starts. */
function MoveDialog({ title, text, from, movesTo, several, strip, urgentTo, othersTo, whyNot, apply, undo, close }: {
  title: string; text: string; from: number; movesTo: (to: number) => RingMove[]; several?: boolean;
  /** What the red strip says, when an urgent one is to be moved. */
  strip?: string;
  /** The urgent ones that would go to this time, to be confirmed first. */
  urgentTo?: (to: number) => UrgentMove[];
  /** Without the urgent ones, if there are others. */
  othersTo?: (to: number) => RingMove[];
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
  const others = othersTo?.(+when) ?? [];
  const [alerted, setAlerted] = useState(false);
  const failure = `Não foi possível deslocar. ${several ? 'Os despertadores podem já ter tocado' : 'O despertador pode já ter tocado'}, o novo horário cai em uma pausa, ou o toque está a mais de um mês.`;
  const move = (which: RingMove[]) => void run(() => apply(which), failure);
  const urgent = urgentTo?.(+when) ?? [];
  const refused = past ? 'Escolha um horário que ainda não passou.' : whyNot?.(+when, now);
  if (alerted && urgent.length) return <ModalCard title="Atenção" icon="warning-outline" close={close}>
    <UrgentAlert urgent={urgent} now={now} busy={busy} error={error} moveAll={() => move(moves)} keep={others.length ? () => move(others) : undefined} back={() => setAlerted(false)} />
  </ModalCard>;
  return <ModalCard title={title} icon="alarm-outline" close={close}>
    {strip && <UrgentStrip text={strip} />}
    <Txt muted>{text}</Txt>
    <View style={s.row}>
      <DateField label="Dia" value={when.toFormat('yyyy-MM-dd')} change={day => setWhen(DateTime.fromISO(`${day}T${when.toFormat('HH:mm')}`))} />
      <TimeField label="Novo horário" value={when.toFormat('HH:mm')} change={time => setWhen(moveTarget(when.toFormat('yyyy-MM-dd'), time, now))} />
    </View>
    {refused && <Txt muted size={12}>{refused}</Txt>}
    <Button title={`Deslocar ${several ? 'todos ' : ''}para ${ringLabel(+when, now)}`} icon="time-outline" busy={busy} disabled={!!refused || !moves.length}
      onPress={() => { if (!urgent.length) return move(moves); Vibration.vibrate([0, 300, 150, 300]); setAlerted(true); }} />
    {!past && !!refused && others.length > 0 && <Button title="Deslocar só os outros" variant="secondary" icon="time-outline" disabled={busy} onPress={() => move(others)} />}
    {undo && undo.at > +now && <Button title={`Voltar para ${ringLabel(undo.at, now)}`} variant="secondary" icon="arrow-undo-outline" disabled={busy}
      onPress={() => void run(undo.run, 'Não foi possível voltar ao horário normal.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The ring to move. `waiting`: the alarm is snoozed or already moved, then from `postponedFrom`. */
type MovableAlarm = { title: string; source: string; at: number; waiting: boolean; postponedFrom?: number };

/** Moves the next ring of one alarm to another time. No other one moves and the repetition stays as it is. */
export function MoveAlarmDialog({ title, source, at, waiting, postponedFrom, urgent, whyNot, apply, undo, close }: MovableAlarm & {
  /** It is of the panel: it calls for a guest. */
  urgent?: boolean;
  whyNot?: (to: number, now: DateTime) => string | undefined; apply: AlarmActions['move']; undo?: () => Promise<void>; close: () => void;
}) {
  const now = DateTime.local();
  return <MoveDialog title="Deslocar despertador" from={at} whyNot={whyNot} apply={apply} close={close}
    strip={urgent ? 'Este é urgente: ele fica sem tocar até o novo horário.' : undefined}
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
  const urgent = cards.filter(card => card.panel);
  const common = cards.filter(card => !card.panel);
  return <MoveDialog title="Deslocar despertadores" several={cards.length > 1} apply={apply} close={close}
    from={Math.min(...cards.map(card => waitingRing(card)!))} movesTo={to => ringMoves(cards, to)}
    strip={urgent.length ? `${urgent.length === 1 ? 'Urgente' : `${urgent.length} urgentes`} na seleção: ${urgent.map(card => card.title).join(', ')}.` : undefined}
    urgentTo={to => urgentMoves(cards, ringMoves(cards, to))} othersTo={common.length ? to => ringMoves(common, to) : undefined}
    whyNot={(to, now) => whyNotMoveAll(urgent, to, now)}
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
