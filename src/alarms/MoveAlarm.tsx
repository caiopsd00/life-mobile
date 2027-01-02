import { DateTime } from 'luxon';
import { useState } from 'react';
import { Pressable, Vibration, View } from 'react-native';
import { Button, DateField, ErrorLabel, Icon, type IconName, ModalCard, TimeField, Txt, s, useTheme } from '../ui';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { wasDispensed } from '../../core/alarms/alarms';
import { alarms } from '../phone/alarms';
import { waitingRing, type AlarmCardState } from '../../core/alarms/alarmList';
import { moveTarget, ringLabel, ringMoves, type RingMove } from '../../core/alarms/move';
import { isUrgent, ofRoutine, urgentMoves, type UrgentMove, whyNotMove, whyNotMoveAll } from '../../core/alarms/panelAlarms';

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

/** One of the two ways a message of the day goes to another time: what moves, and what happens to the message. */
function WayToMove({ icon, title, text, disabled, onPress }: { icon: IconName; title: string; text: string; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${title}. ${text}`} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} android_ripple={{ color: t.tint }}
    style={({ pressed }) => [s.row, { gap: 14, minHeight: 72, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 16, borderWidth: 1, borderColor: t.border, backgroundColor: t.alt, overflow: 'hidden', opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}>
    <Icon name={icon} size={24} color={t.accent} />
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}><Txt bold size={15}>{title}</Txt><Txt muted size={13}>{text}</Txt></View>
    <Icon name="chevron-forward" size={18} color={t.muted} />
  </Pressable>;
}
/** With messages of the day among the alarms to move, asks if only the alarm goes or the message too, which is then made ready at the new time. */
function WaysToMove({ to, now, dues, several, disabled, still, move }: {
  to: number; now: DateTime; /** When each message is made ready, as it is. */ dues: number[]; several: boolean; disabled: boolean;
  /** The alarm is already there. */
  still: boolean; move: (along: boolean) => void;
}) {
  const when = `às ${DateTime.fromMillis(to).toFormat('HH:mm')}`;
  const last = Math.max(...dues);
  const one = dues.length === 1;
  const early = to < last;
  // It is of the same day the alarm goes to.
  const hour = DateTime.fromMillis(last).toFormat('HH:mm');
  return <View style={{ gap: 10 }}>
    <WayToMove icon="alarm-outline" title={several ? 'Só os despertadores' : 'Só o despertador'} disabled={disabled || early || still} onPress={() => move(false)}
      text={early ? one ? `A mensagem só fica pronta às ${hour}. Para tocar antes, use a opção de baixo.` : 'Nem todas as mensagens estariam prontas. Para tocar antes, use a opção de baixo.'
        : !one ? 'As mensagens ficam prontas na hora de cada uma e esperam você.' : last <= +now ? 'A mensagem já está pronta e espera você.' : `A mensagem fica pronta às ${hour} e espera você.`} />
    <WayToMove icon="chatbubble-ellipses-outline" title={`${several ? 'Despertadores' : 'Despertador'} e ${one ? 'mensagem' : 'mensagens'}`} disabled={disabled || still && dues.every(due => due === to)} onPress={() => move(true)}
      text={`${one ? 'A mensagem é preparada' : 'As mensagens são preparadas'} ${when}, com a conversa dessa hora.`} />
  </View>;
}

/** The choice of the day and time, earlier or later than the current ring, which is where it starts. */
function MoveDialog({ title, text, from, movesTo, several, dues, strip, urgentTo, othersTo, whyNot, apply, undo, close }: {
  title: string; text: string; from: number; movesTo: (to: number) => RingMove[]; several?: boolean;
  /** When the messages of the day among them are made ready: then he says if they go along. */
  dues?: number[];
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
  const [alerted, setAlerted] = useState<{ along: boolean }>();
  const failure = dues?.length ? 'Não foi possível deslocar. O painel pode estar sem conexão, ou a mensagem já chamou você.' : `Não foi possível deslocar. ${several ? 'Os despertadores podem já ter tocado' : 'O despertador pode já ter tocado'}, o novo horário cai em uma pausa, ou o toque está a mais de um mês.`;
  const move = (which: RingMove[], along: boolean) => void run(() => apply(along ? which.map(one => ofRoutine(one.source) ? { ...one, due: one.to } : one) : which), failure);
  const urgent = urgentTo?.(+when) ?? [];
  const refused = past ? 'Escolha um horário que ainda não passou.' : whyNot?.(+when, now);
  /** The urgent ones are confirmed first. */
  const ask = (along: boolean) => { if (!urgent.length) return move(moves, along); Vibration.vibrate([0, 300, 150, 300]); setAlerted({ along }); };
  if (alerted && urgent.length) return <ModalCard title="Atenção" icon="warning-outline" close={close}>
    <UrgentAlert urgent={urgent} now={now} busy={busy} error={error} moveAll={() => move(moves, alerted.along)} keep={others.length ? () => move(others, alerted.along) : undefined} back={() => setAlerted(undefined)} />
  </ModalCard>;
  return <ModalCard title={title} icon="alarm-outline" close={close}>
    {strip && <UrgentStrip text={strip} />}
    <Txt muted>{text}</Txt>
    <View style={s.row}>
      <DateField label="Dia" value={when.toFormat('yyyy-MM-dd')} change={day => setWhen(DateTime.fromISO(`${day}T${when.toFormat('HH:mm')}`))} />
      <TimeField label="Novo horário" value={when.toFormat('HH:mm')} change={time => setWhen(moveTarget(when.toFormat('yyyy-MM-dd'), time, now))} />
    </View>
    {refused && <Txt muted size={12}>{refused}</Txt>}
    {dues?.length ? <WaysToMove to={+when} now={now} dues={dues} several={!!several} disabled={busy || !!refused} still={moves.every(({ at, to }) => at === to)} move={ask} />
      : <Button title={`Deslocar ${several ? 'todos ' : ''}para ${ringLabel(+when, now)}`} icon="time-outline" busy={busy} disabled={!!refused || !moves.length} onPress={() => ask(false)} />}
    {!past && !!refused && others.length > 0 && <Button title="Deslocar só os outros" variant="secondary" icon="time-outline" disabled={busy} onPress={() => move(others, false)} />}
    {undo && undo.at > +now && <Button title={`Voltar para ${ringLabel(undo.at, now)}`} variant="secondary" icon="arrow-undo-outline" disabled={busy}
      onPress={() => void run(undo.run, 'Não foi possível voltar ao horário normal.')} />}
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The ring to move. `waiting`: the alarm is snoozed or already moved, then from `postponedFrom`. */
type MovableAlarm = { title: string; source: string; at: number; waiting: boolean; postponedFrom?: number };

/** Moves the next ring of one alarm to another time. No other one moves and the repetition stays as it is. */
export function MoveAlarmDialog({ title, source, at, waiting, postponedFrom, urgent, routine, whyNot, apply, undo, close }: MovableAlarm & {
  /** It is of the panel: it calls for a guest. */
  urgent?: boolean;
  /** It is of a message of the day, made ready at `due`. */
  routine?: { due: number };
  whyNot?: (to: number, now: DateTime) => string | undefined; apply: AlarmActions['move']; undo?: () => Promise<void>; close: () => void;
}) {
  const now = DateTime.local();
  return <MoveDialog title="Deslocar despertador" from={at} whyNot={whyNot} apply={apply} close={close}
    dues={routine && [routine.due]} strip={urgent ? 'Este é urgente: ele fica sem tocar até o novo horário.' : undefined}
    text={postponedFrom === undefined ? `${title} · ${routine ? 'escolha o novo horário.' : 'só o próximo toque muda.'}`
      : `${title} · deslocado de ${ringLabel(postponedFrom, now)} para ${ringLabel(at, now)}.`}
    movesTo={to => to === at && !routine ? [] : [{ source, at, to, waiting }]}
    undo={undo && postponedFrom !== undefined ? { at: postponedFrom, run: undo } : undefined} />;
}

/** Moves several alarms to the same time. Only those switched on move; `total` counts the selection, to tell about the others. */
export function BulkMoveDialog({ cards, total, apply, close }: {
  cards: AlarmCardState[]; total: number; apply: AlarmActions['move']; close: () => void;
}) {
  const others = total - cards.length;
  const ofPanel = cards.filter(card => card.panel);
  const urgent = ofPanel.filter(isUrgent);
  const dues = cards.flatMap(card => card.panel?.routine?.due ?? []);
  /** The ones not urgent that can go to this time. */
  const common = (to: number) => cards.filter(card => !isUrgent(card) && !whyNotMove(card, to, DateTime.local()));
  return <MoveDialog title="Deslocar despertadores" several={cards.length > 1} apply={apply} close={close}
    from={Math.min(...cards.map(card => waitingRing(card)!))} movesTo={to => ringMoves(cards, to)}
    strip={urgent.length ? `${urgent.length === 1 ? 'Urgente' : `${urgent.length} urgentes`} na seleção: ${urgent.map(card => card.title).join(', ')}.` : undefined}
    urgentTo={to => urgentMoves(cards, ringMoves(cards, to))} othersTo={to => ringMoves(common(to), to)} dues={dues}
    whyNot={(to, now) => whyNotMoveAll(ofPanel, to, now)}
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
