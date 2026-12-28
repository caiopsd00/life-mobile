import { type ComponentRef, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Vibration, View, type ViewStyle } from 'react-native';
import { useTheme } from '../ui';
import type { ShownOccurrence } from './agendaView';
import { pulledMinutes } from './agendaLayout';
import { asButton, dropClick, onComputer, onEscape, pullToDrag, withMouse } from '../shared/pointer';

const holdToDrag = 450;
/** Moved and still not shown elsewhere after this, the card is no longer waited for. */
const longestToShow = 3000;
const edgeHeight = 6;
type Moved = { days: number; minutes: number; /** The card stayed and only its bottom edge went. */ onlyEnd?: boolean };
export type Drop = Moved & { item: ShownOccurrence };
export type DragControl = { columnWidth: number; hourHeight: number; start: (stamp: number) => void; end: () => void; /** Gives whether it moved, when that takes a while to be known. */ drop: (drop: Drop) => Promise<boolean> | undefined;
  /** Another way to turn the finger's travel into days and minutes, and back into where the card goes: the Cronograma moves sideways. */
  snap?: (dx: number, dy: number) => { days: number; minutes: number };
  offset?: (moved: { days: number; minutes: number }) => { x: number; y: number };
  /** With a mouse, how many minutes the end of a commitment goes when the bottom edge of its card is pulled this far, to this place of the window. */
  stretch?: (item: ShownOccurrence, dy: number, at: { x: number; y: number }) => number;
};

const hours = ({ start, end }: ShownOccurrence) => `${+start}:${+end}`;

/**
 * A card that opens on a tap and, held for a moment, can be dragged to another time or day, as in calendar apps.
 * Before the hold completes, moving the finger scrolls the grid as usual; a mouse pulls the card at once, or only its bottom edge.
 */
export function DraggableCard({ item, label, style, open, drag, stamp, edge, children }: {
  item: ShownOccurrence; label: string; style: ViewStyle & { height?: number }; open: (item: ShownOccurrence) => void; drag?: DragControl; stamp: number;
  /** Its bottom is where the commitment ends, and there is room to pull it apart from the card. */
  edge?: boolean;
  /** `height`: how tall it is now, while its edge is pulled. */
  children: (moved?: string, height?: number) => ReactNode;
}) {
  const t = useTheme();
  const [pressed, setPressed] = useState(false);
  const [moved, setMoved] = useState<Moved>();
  const props = useRef({ item, open, drag, stamp });
  props.current = { item, open, drag, stamp };
  // On the computer the change goes to the server and back: until it is here, the card stays where it was let go.
  const [left, setLeft] = useState<string>();
  if (left !== undefined && left !== hours(item)) { setLeft(undefined); setMoved(undefined); }
  const gesture = useRef({ timer: undefined as ReturnType<typeof setTimeout> | undefined, active: false, lifted: false, travelled: false, days: 0, minutes: 0, onlyEnd: false });
  const bottom = useRef<ComponentRef<typeof View>>(null);
  const give = useRef<(released: boolean) => void>(undefined);
  // Esc, with a mouse, leaves it where it was.
  useEffect(() => {
    if (!moved || left !== undefined || !onComputer) return;
    return onEscape(() => { gesture.current.travelled = true; give.current?.(false); });
  }, [!moved, left]);
  // A card that leaves the screen while held, as when a sync deletes its commitment, lets the grid scroll again.
  useEffect(() => () => {
    clearTimeout(gesture.current.timer);
    if (gesture.current.active) props.current.drag?.end();
  }, []);
  const responder = useMemo(() => {
    const finish = (released: boolean) => {
      const current = gesture.current;
      clearTimeout(current.timer);
      setPressed(false);
      const { item, open, drag } = props.current;
      if (current.active) {
        current.active = false;
        drag?.end();
        const going = released && (current.days || current.minutes) ? drag?.drop({ item, days: current.days, minutes: current.minutes, onlyEnd: current.onlyEnd }) : undefined;
        if (!going || !onComputer) { setMoved(undefined); return; }
        setLeft(hours(item));
        const back = () => { if (!gesture.current.active) { setLeft(undefined); setMoved(undefined); } };
        void going.then(done => { if (done) current.timer = setTimeout(back, longestToShow); else back(); });
      } else if (released && !current.travelled) {
        open(item);
      }
    };
    give.current = finish;
    const lift = () => {
      gesture.current.active = gesture.current.lifted = true;
      Vibration.vibrate(20);
      props.current.drag?.start(props.current.stamp);
      setLeft(undefined);
      setMoved({ days: 0, minutes: 0, onlyEnd: gesture.current.onlyEnd });
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // Until the hold completes, the grid may still take the touch to scroll.
      onShouldBlockNativeResponder: () => false,
      onPanResponderTerminationRequest: () => !gesture.current.active,
      onPanResponderGrant: ({ nativeEvent }) => {
        const current = gesture.current;
        const { type, target } = nativeEvent as unknown as { type?: string; target: unknown };
        Object.assign(current, { active: false, lifted: false, travelled: false, days: 0, minutes: 0,
          onlyEnd: type === 'mousedown' && !!bottom.current && target === bottom.current });
        setPressed(true);
        if (!props.current.drag) return;
        if (!withMouse) current.timer = setTimeout(() => { if (!current.travelled) lift(); }, holdToDrag);
      },
      onPanResponderMove: (_, { dx, dy, moveX, moveY }) => {
        const current = gesture.current;
        const drag = props.current.drag;
        if (withMouse && drag && !current.active && !current.travelled && Math.hypot(dx, dy) >= pullToDrag) lift();
        if (!current.active || !drag) {
          if (withMouse && drag) return;
          if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { current.travelled = true; clearTimeout(current.timer); setPressed(false); }
          return;
        }
        const { onlyEnd } = current;
        const { days, minutes } = onlyEnd ? { days: 0, minutes: drag.stretch?.(props.current.item, dy, { x: moveX, y: moveY }) ?? 0 }
          : drag.snap?.(dx, dy) ?? { days: Math.round(dx / drag.columnWidth), minutes: pulledMinutes(dy, drag.hourHeight) };
        if (days === current.days && minutes === current.minutes) return;
        Object.assign(current, { days, minutes });
        setMoved({ days, minutes, onlyEnd });
      },
      onPanResponderRelease: () => { if (gesture.current.lifted) dropClick(); finish(true); },
      onPanResponderTerminate: () => finish(false),
    });
  }, []);
  const target = moved && (() => {
    const { days, minutes, onlyEnd } = moved;
    const start = item.start.toLocal().plus(onlyEnd ? {} : { days, minutes });
    const end = item.end.toLocal().plus({ days, minutes });
    return `${days ? `${start.setLocale('pt-BR').toFormat('ccc dd/MM')} · ` : ''}${start.toFormat('HH:mm')} – ${end.toFormat('HH:mm')}`;
  })();
  const height = moved?.onlyEnd ? Math.max(Number(style.minHeight ?? 0), (style.height ?? 0) + moved.minutes / 60 * (drag?.hourHeight ?? 0)) : undefined;
  return <View {...responder.panHandlers} {...asButton(() => open(item))} accessible accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint={drag ? `Toque para abrir. Segure e arraste para mudar ${drag.snap ? 'de lugar' : 'o horário ou o dia'}.` : undefined}
    accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => open(item)}
    style={[onComputer && { cursor: moved ? moved.onlyEnd ? 'ns-resize' : 'grabbing' : 'pointer', userSelect: 'none' } as ViewStyle, style, { opacity: (Number(style.opacity ?? 1)) * (pressed && !moved ? 0.75 : 1) }, moved && {
      ...(height !== undefined ? { height } : { transform: (({ x, y }) => [{ translateX: x }, { translateY: y }])(drag?.offset?.(moved)
        ?? { x: moved.days * (drag?.columnWidth ?? 0), y: moved.minutes / 60 * (drag?.hourHeight ?? 0) }) }),
      zIndex: 20, elevation: 8, opacity: 0.92, borderWidth: 2, borderColor: t.accent,
    }]}>
    {children(target, height)}
    {edge && drag?.stretch && <View ref={bottom} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: edgeHeight, cursor: 'ns-resize' } as unknown as ViewStyle} />}
  </View>;
}
