import type { DateTime } from 'luxon';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type ViewProps } from 'react-native';
import { dayKey } from '../../core/model';
import { followMouse, pressedAt, withMouse } from '../shared/pointer';
import { Txt, useTheme } from '../ui';
import { pulledHours } from './agendaLayout';

export const clockFormat = (i: number) => `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;

type Down = { button: number; clientX: number; clientY: number; currentTarget: { getBoundingClientRect: () => { top: number } } };

/**
 * The hours of a day under its cards: a press on them creates a commitment at that time, and a mouse pulled over them one that also
 * ends where it is let go. One touch target per day instead of one per slot: the slot comes from the touch position.
 */
export function EmptyHours({ day, label, ticks, slotHeight, hourHeight, add, inside, children }: {
  day: DateTime; label: string; ticks: number[]; slotHeight: number; hourHeight: number; add: (day: string, time?: string, minutes?: number) => void;
  /** Whether a place of the window is over the hours on screen: let go anywhere else, nothing is created. */
  inside: (at: { x: number; y: number }) => boolean; children: ReactNode;
}) {
  const t = useTheme();
  const from = useRef<ReturnType<typeof pressedAt>>(undefined);
  const [pulled, setPulled] = useState<ReturnType<typeof pulledHours>>();
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);
  const follow = ({ button, clientX, clientY, currentTarget }: Down) => {
    if (button !== 0) return;
    // Read each time: the wheel still scrolls the hours meanwhile.
    const within = (y: number) => y - currentTarget.getBoundingClientRect().top;
    const first = within(clientY);
    const range = (at: { x: number; y: number }) => inside(at) ? pulledHours(first, within(at.y), hourHeight) : undefined;
    stop.current?.();
    stop.current = followMouse({ clientX, clientY }, at => setPulled(range(at)), at => {
      setPulled(undefined);
      const hours = at && range(at);
      if (hours) add(dayKey(day), clockFormat(hours.start), hours.minutes);
    });
  };
  return <>
    <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={`Novo compromisso em ${label}`}
      accessibilityHint="Toque no horário desejado da coluna para criar um compromisso."
      {...(withMouse ? { onMouseDown: follow } : {}) as unknown as ViewProps}
      onPressIn={event => { from.current = withMouse ? pressedAt(event) : undefined; }}
      onPress={event => {
        // A mouse that slips a little still means where it went down.
        const at = from.current ?? pressedAt(event);
        const slot = at && Math.max(0, Math.min(ticks.length - 1, Math.floor(at.y / slotHeight)));
        add(dayKey(day), slot === undefined ? undefined : clockFormat(ticks[slot]));
      }}>{children}</Pressable>
    {pulled && <View pointerEvents="none" style={{ position: 'absolute', left: 1, right: 1, top: pulled.start * hourHeight / 60, height: pulled.minutes * hourHeight / 60,
      zIndex: 20, paddingHorizontal: 5, borderRadius: 6, borderWidth: 2, borderColor: t.accent, backgroundColor: t.tint, opacity: 0.92 }}>
      <Txt size={11} bold lines={1}>{`${clockFormat(pulled.start)} – ${clockFormat((pulled.start + pulled.minutes) % 1440)}`}</Txt>
    </View>}
  </>;
}
