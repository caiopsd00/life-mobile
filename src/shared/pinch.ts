import type { GestureResponderEvent } from 'react-native';

/** The pinch of the Agenda and of the Timeline: sideways or up and down, around the point between the fingers. */

/** Fingers closer than this barely move apart, and would change the zoom at every pixel. */
const minSpan = 48;
/** How far apart the fingers went since the pinch began: above 1 apart, below 1 together. */
export const pinchRatio = (startSpan: number, span: number) => Math.max(minSpan, span) / Math.max(minSpan, startSpan);

export const twoFingers = (event: GestureResponderEvent) => event.nativeEvent.touches.length >= 2;

/** The distance between the fingers on each axis and the point between them. */
export function fingerSpans(event: GestureResponderEvent) {
  const [a, b] = event.nativeEvent.touches;
  return { x: Math.abs(a.pageX - b.pageX), y: Math.abs(a.pageY - b.pageY), midX: (a.pageX + b.pageX) / 2, midY: (a.pageY + b.pageY) / 2 };
}

/** The direction of a pinch, decided when it begins: the axis on which the fingers are further apart. */
export function pinchAxis(event: GestureResponderEvent) {
  const spans = fingerSpans(event);
  const axis: 'x' | 'y' = spans.y > spans.x ? 'y' : 'x';
  return { ...spans, axis, span: spans[axis] };
}
