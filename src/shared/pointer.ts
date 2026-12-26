import { type GestureResponderEvent, Platform, type TextInputProps, type ViewProps } from 'react-native';

/** Where in the pressed view a press was. In a browser the click of a mouse only tells where it was on the page, and one of the keyboard was nowhere. */
export function pressedAt({ nativeEvent, currentTarget }: GestureResponderEvent): { x: number; y: number } | undefined {
  if (Number.isFinite(nativeEvent.locationX)) return { x: nativeEvent.locationX, y: nativeEvent.locationY };
  const { clientX, clientY, detail } = nativeEvent as unknown as { clientX: number; clientY: number; detail: number };
  if (!detail) return undefined;
  const { left, top } = (currentTarget as unknown as { getBoundingClientRect: () => { left: number; top: number } }).getBoundingClientRect();
  return { x: clientX - left, y: clientY - top };
}

/** On the computer there are a keyboard and a mouse, and no Android: what is only for them asks this. */
export const onComputer = Platform.OS === 'web';

type Escape = { key: string; stopPropagation: () => void; preventDefault: () => void };
type Listening = (kind: 'keydown', listener: (event: Escape) => void, first: boolean) => void;
/** Calls back when Esc is pressed, before anything else hears of it; returns how to stop. */
export function onEscape(then: () => void) {
  const { addEventListener, removeEventListener } = globalThis as unknown as { addEventListener: Listening; removeEventListener: Listening };
  const press = (event: Escape) => { if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); then(); } };
  addEventListener('keydown', press, true);
  return () => removeEventListener('keydown', press, true);
}

type Browser = { matchMedia?: (query: string) => { matches: boolean } };
/** With a mouse, holding and pulling is never a scroll. */
export const withMouse = onComputer && !!(globalThis as Browser).matchMedia?.('(pointer: fine)').matches;

type Pressed = { key?: string; stopPropagation: () => void; preventDefault: () => void };
/** What a view that answers to touches on its own needs in a browser: the click that ends them is not also of what is under it, and Enter opens it. */
export const asButton = (open: () => void) => (onComputer ? {
  onClick: (event: Pressed) => event.stopPropagation(),
  onKeyDown: (event: Pressed) => {
    if (event.key !== 'Enter') return;
    event.stopPropagation(); event.preventDefault();
    open();
  },
} : {}) as ViewProps;

type Typed = { nativeEvent: { key: string; shiftKey?: boolean; isComposing?: boolean }; preventDefault: () => void };
/** In a message, Enter sends it and Shift+Enter breaks the line. An accent still being composed takes the Enter to itself. */
export const sendsWithEnter = (send: () => void) => (onComputer ? {
  onKeyPress: (event: Typed) => {
    const { key, shiftKey, isComposing } = event.nativeEvent;
    if (key !== 'Enter' || shiftKey || isComposing) return;
    event.preventDefault();
    send();
  },
} : {}) as TextInputProps;
/** Takes the keyboard to a field, unless it is somewhere else by the user's choice. */
export function focusWhenFree(field: { focus: () => void } | null) {
  const { document } = globalThis as unknown as { document: { activeElement: unknown; body: unknown } };
  if (!document.activeElement || document.activeElement === document.body) field?.focus();
}
