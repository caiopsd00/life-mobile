import { type GestureResponderEvent, Platform, type TextInputProps, type ViewProps } from 'react-native';

/** The press of a key, which a browser gives as a click that was nowhere on the page. */
export const byKeyboard = (event: object) => (event as { detail?: number }).detail === 0;
/** Where in the pressed view a press was. In a browser the click of a mouse only tells where it was on the page, and one of the keyboard was nowhere. */
export function pressedAt({ nativeEvent, currentTarget }: GestureResponderEvent): { x: number; y: number } | undefined {
  if (Number.isFinite(nativeEvent.locationX)) return { x: nativeEvent.locationX, y: nativeEvent.locationY };
  if (byKeyboard(nativeEvent)) return undefined;
  const { clientX, clientY } = nativeEvent as unknown as { clientX: number; clientY: number };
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

/** The click that ends the pull of a card is of nothing else: let go outside the card, the browser gives it to what is around both. */
export function dropClick() {
  if (!onComputer) return;
  type Click = { stopPropagation: () => void };
  type Clicks = (kind: 'click', listener: (event: Click) => void, first: boolean) => void;
  const { addEventListener, removeEventListener } = globalThis as unknown as { addEventListener: Clicks; removeEventListener: Clicks };
  const stop = (event: Click) => event.stopPropagation();
  addEventListener('click', stop, true);
  setTimeout(() => removeEventListener('click', stop, true));
}

/** How far a mouse pulls something before it goes along: less is still a click. */
export const pullToDrag = 5;
type Mouse = { clientX: number; clientY: number; button: number; buttons: number };
type Mice = (kind: 'mousemove' | 'mouseup', listener: (event: Mouse) => void) => void;
/**
 * Follows a mouse from where its button went down: `pull`, each time it moves, and `over`, where it was let go, or nowhere when Esc
 * gave it up. It begins `least` up or down from there: less, or only to the side, is still a click. A finger never gets here, as a
 * browser only makes a mouse of it once it is a tap. Returns how to stop.
 */
export function followMouse(down: Pick<Mouse, 'clientY'>, least: number, pull: (at: { x: number; y: number }) => void, over: (at?: { x: number; y: number }) => void) {
  const { addEventListener, removeEventListener } = globalThis as unknown as { addEventListener: Mice; removeEventListener: Mice };
  const at = ({ clientX, clientY }: Mouse) => ({ x: clientX, y: clientY });
  let deaf: (() => void) | undefined;
  let gaveUp = false;
  const stop = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); deaf?.(); };
  const move = (event: Mouse) => {
    // Let go where the page could not see it.
    if (!(event.buttons & 1)) { stop(); if (!gaveUp) over(); return; }
    if (!deaf) {
      if (Math.abs(event.clientY - down.clientY) < least) return;
      deaf = onEscape(() => { if (!gaveUp) { gaveUp = true; over(); } });
    }
    if (!gaveUp) pull(at(event));
  };
  const up = (event: Mouse) => {
    if (event.button !== 0) return;
    stop();
    if (!deaf) return;
    dropClick();
    if (!gaveUp) over(at(event));
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
  return stop;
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
export const sendsWithEnter = (send: () => void) => (withMouse ? {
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
