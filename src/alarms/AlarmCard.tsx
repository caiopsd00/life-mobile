import { DateTime } from 'luxon';
import { memo, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, Pressable, Switch, Text, Vibration, View } from 'react-native';
import { washLook } from '../agenda/cardColors';
import type { Calendar } from '../../core/model';
import { Icon, s, Txt, useTheme } from '../ui';
import { alarms } from '../phone/alarms';
import { alarmDuration, offLabel, repeatLabel, waitLabel } from '../../core/alarms/alarmLabels';
import { waitingRing, type AlarmCardState } from '../../core/alarms/alarmList';
import { type QuietNow, silences, wasDueLabel } from '../../core/alarms/quiet';

function SwipeAlarm({ disabled, remove, children }: { disabled: boolean; remove: () => Promise<void>; children: ReactNode }) {
  const t = useTheme();
  const width = useRef(300);
  const offset = useRef(new Animated.Value(0)).current;
  const latest = useRef({ disabled, remove });
  latest.current = { disabled, remove };
  const committing = useRef(false);
  const [dragging, setDragging] = useState(false);
  const reset = () => Animated.spring(offset, { toValue: 0, useNativeDriver: true, overshootClamping: true }).start(() => setDragging(false));
  const gesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) =>
      !latest.current.disabled && !committing.current && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5,
    onPanResponderGrant: () => setDragging(true),
    onPanResponderMove: (_, { dx }) => offset.setValue(dx),
    onPanResponderTerminate: reset,
    onPanResponderRelease: (_, { dx }) => {
      if (Math.abs(dx) < Math.min(120, width.current * 0.34) || latest.current.disabled) { reset(); return; }
      committing.current = true;
      Animated.timing(offset, { toValue: Math.sign(dx) * width.current, duration: 150, useNativeDriver: true }).start(({ finished }) => {
        if (!finished) { committing.current = false; reset(); return; }
        void latest.current.remove().finally(() => {
          committing.current = false;
          reset();
        });
      });
    },
  }), [offset]);
  return <View onLayout={event => { width.current = event.nativeEvent.layout.width; }}
    style={{ borderRadius: 24, overflow: 'hidden', backgroundColor: dragging ? t.danger : t.background }}>
    {dragging && <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 24, right: 24,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Icon name="trash-outline" size={24} color={t.background} /><Icon name="trash-outline" size={24} color={t.background} />
    </View>}
    <Animated.View {...gesture.panHandlers} style={{ backgroundColor: t.background, transform: [{ translateX: offset }] }}>
      {children}
    </Animated.View>
  </View>;
}

/** A text action on the header line of a card, as tall to the touch as a button. */
function CardAction({ text, label, disabled, onPress }: { text: string; label: string; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    hitSlop={{ top: 15, bottom: 15, left: 5, right: 5 }}><Txt size={13} bold color={t.text}>{text}</Txt></Pressable>;
}

/** What a card asks of the list. */
export type AlarmCardActions = {
  open: (card: AlarmCardState) => void; select: (card: AlarmCardState) => void;
  move: (card: AlarmCardState) => void; dismiss: (card: AlarmCardState) => void; stopSnooze: (card: AlarmCardState) => void;
  toggle: (card: AlarmCardState, active: boolean) => void; remove: (card: AlarmCardState) => Promise<void>;
};

/** One alarm of the list. `locked`: another change is being saved. `act` never changes, so a card is drawn again only when it changed. */
export const AlarmCard = memo(function AlarmCard({ card, calendar, on, busy, locked, selecting, picked, now, quiet, act, readOnly }: {
  card: AlarmCardState; calendar?: Calendar; on: boolean; busy: boolean; locked: boolean; selecting: boolean; picked: boolean; now: DateTime; quiet?: QuietNow | null;
  /** `readOnly`: the card only shows and opens. */
  act: AlarmCardActions; readOnly?: boolean;
}) {
  const t = useTheme();
  const { entry, alarm, title } = card;
  const standalone = entry.kind === 'alarm';
  // An alarm of the panel is neither edited nor turned off here: it is only selected to go to another time.
  const fixed = !!readOnly || !!card.panel;
  const selectable = !readOnly && (!card.panel || !!alarms);
  const color = entry.color || calendar?.color || t.accent;
  // Off, the card has no color.
  const look = on ? washLook(color, 0.19, t) : { fill: t.surface, text: t.muted, soft: t.muted };
  const offset = alarm.alarmOffset ?? 0;
  // Paused, it is on and says so; off, it says when it would ring, and how it repeats goes below.
  const header = card.pauseLabel ?? (on ? card.dayLabel : offLabel(card.offAt ?? card.nextAt, now));
  const details = [
    card.panel?.note,
    standalone && !on && entry.frequency !== 'none' && repeatLabel(entry),
    !standalone && calendar?.name,
    !standalone && (offset ? `${alarmDuration(offset)} antes de ${entry.title}` : title !== entry.title ? entry.title : undefined),
  ].filter(Boolean).join(' · ');
  const until = card.snoozedUntil === undefined ? undefined : DateTime.fromMillis(card.snoozedUntil);
  const waiting = until && `${card.postponedFrom === undefined ? 'Soneca' : 'Deslocado'} ${until.toFormat(until.hasSame(now, 'day') ? 'HH:mm' : until.diff(now, 'days').days < 6 ? 'ccc HH:mm' : 'dd/MM HH:mm', { locale: 'pt-BR' })}`;
  const ring = waitingRing(card);
  const silent = !!quiet && on && ring !== undefined && silences(quiet, card, ring);
  const kept = on && card.kept !== undefined ? `Guardado · era para tocar ${wasDueLabel(card.kept, now)}` : undefined;
  const status = kept ? kept.toLowerCase() : on ? waiting ? waiting.toLowerCase()
    : card.nextAt ? `toca ${waitLabel(Math.ceil((card.nextAt - Date.now()) / 60_000))}` : '' : '';
  return <SwipeAlarm disabled={locked || selecting || fixed} remove={() => act.remove(card)}><Pressable accessibilityRole={selecting ? 'checkbox' : 'button'}
    accessibilityState={selecting ? { checked: picked } : undefined}
    accessibilityActions={[...fixed ? [] : [{ name: 'delete', label: 'Excluir despertador' }], ...selectable ? [{ name: 'longpress', label: 'Selecionar' }] : []]}
    onAccessibilityAction={event => {
      if (event.nativeEvent.actionName === 'delete') void act.remove(card);
      if (event.nativeEvent.actionName === 'longpress') act.select(card);
    }}
    accessibilityLabel={`${title}, ${card.time}, ${[header, status, !kept && silent && 'em Não perturbe'].filter(Boolean).join(', ')}. ${card.panel ? `${card.panel.note}${selecting ? '' : ' Toque para abrir no painel.'}` : selecting || readOnly ? '' : 'Toque para editar. Segure para selecionar.'}`}
    onPress={() => !selecting ? act.open(card) : card.panel && !selectable ? undefined : act.select(card)}
    onLongPress={() => { if (selecting || locked || !selectable) return; Vibration.vibrate(15); act.select(card); }}
    android_ripple={{ color: `${color}55` }}
    style={{ borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14, gap: 4, overflow: 'hidden', borderWidth: picked ? 2 : 1,
      backgroundColor: look.fill, borderColor: picked ? t.accent : on ? `${color}99` : t.border }}>
    <View style={[s.row, { minHeight: 28 }]}>
      {selecting && (!card.panel || selectable) && <Icon name={picked ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={picked ? t.accent : t.muted} />}
      {card.pauseLabel && <Icon name="pause-circle-outline" size={17} color={look.text} />}
      <View style={{ flexShrink: 1 }}><Txt size={13} bold lines={1} color={look.text}>{header}</Txt></View>
      <View style={{ flex: 1, minWidth: 60 }}><Txt size={13} color={look.soft} lines={1}>{title}</Txt></View>
      {!selecting && !readOnly && kept && !!alarms?.endQuiet && <CardAction text="Dispensar" label={`Dispensar ${title}, guardado pelo Não perturbe`} disabled={busy} onPress={() => act.dismiss(card)} />}
      {!selecting && !readOnly && on && !kept && ring !== undefined && <View style={[s.row, { gap: 10 }]}>
        {!!alarms && <CardAction text={waiting ?? 'Deslocar'} disabled={busy} onPress={() => act.move(card)}
            label={waiting ? `${waiting}. Toque para mudar o horário de ${title}.` : `Deslocar o próximo toque de ${title}`} />}
        {!card.panel && !!alarms && <View style={{ width: 1, height: 14, backgroundColor: t.muted }} />}
        {card.panel ? null : card.snoozedUntil !== undefined && card.postponedFrom === undefined
          ? <CardAction text="Desativar" label={`Desativar a soneca de ${title}`} disabled={busy} onPress={() => act.stopSnooze(card)} />
          : <CardAction text="Dispensar" label={`Dispensar o próximo toque de ${title}`} disabled={busy} onPress={() => act.dismiss(card)} />}
      </View>}
    </View>
    <View style={s.between}>
      <View style={[s.row, { flex: 1 }]}>
        <Text style={{ fontSize: 46, lineHeight: 54, color: look.text, fontWeight: on ? '700' : '300', letterSpacing: -0.5 }}>{card.time}</Text>
        {(silent || !!kept) && <Icon name="moon" size={18} color={look.text} />}
      </View>
      {!card.panel && <Switch accessibilityLabel={`Despertador ${title}`} value={on} disabled={selecting || busy || !!readOnly || !card.canRing && !on}
        onValueChange={value => act.toggle(card, value)} trackColor={{ true: t.primary, false: t.border }}
        thumbColor={on ? t.switchThumb : undefined} />}
    </View>
    {!!kept && <Txt size={13} bold color={look.text}>{kept}</Txt>}
    {!!details && <Txt color={look.soft} size={12} lines={2}>{details}</Txt>}
  </Pressable></SwipeAlarm>;
});
