import { type GestureResponderEvent, Platform, type ViewProps } from 'react-native';

/** Where in the pressed view a press was. In a browser the click of a mouse only tells where it was on the page, and one of the keyboard was nowhere. */
export function pressedAt({ nativeEvent, currentTarget }: GestureResponderEvent): { x: number; y: number } | undefined {
  if (Number.isFinite(nativeEvent.locationX)) return { x: nativeEvent.locationX, y: nativeEvent.locationY };
  const { clientX, clientY, detail } = nativeEvent as unknown as { clientX: number; clientY: number; detail: number };
  if (!detail) return undefined;
  const { left, top } = (currentTarget as unknown as { getBoundingClientRect: () => { left: number; top: number } }).getBoundingClientRect();
  return { x: clientX - left, y: clientY - top };
}

type Browser = { matchMedia?: (query: string) => { matches: boolean } };
/** With a mouse, holding and pulling is never a scroll. */
export const withMouse = Platform.OS === 'web' && !!(globalThis as Browser).matchMedia?.('(pointer: fine)').matches;

type Pressed = { key?: string; stopPropagation: () => void; preventDefault: () => void };
/** What a view that answers to touches on its own needs in a browser: the click that ends them is not also of what is under it, and Enter opens it. */
export const asButton = (open: () => void) => (Platform.OS === 'web' ? {
  onClick: (event: Pressed) => event.stopPropagation(),
  onKeyDown: (event: Pressed) => {
    if (event.key !== 'Enter') return;
    event.stopPropagation(); event.preventDefault();
    open();
  },
} : {}) as ViewProps;
