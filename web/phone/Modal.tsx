import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import type { ModalProps } from 'react-native';
import { Modal as WebModal } from 'react-native-web';

const enabled = ':not([aria-disabled="true"])';
/** What the dialog is for; one that erases something has none, and begins at the way out. */
const main = `[data-testid="primary"]${enabled}`;
const buttons = (within: HTMLElement) => [...within.querySelectorAll<HTMLElement>(`[role="button"]${enabled}`)].filter(button => button.tabIndex >= 0 && button.ariaLabel !== 'Fechar');
function firstFocus(within: HTMLElement) {
  const all = buttons(within);
  return within.querySelector<HTMLElement>('input:not([type="checkbox"]), textarea')
    ?? (within.querySelector('[data-testid="danger"]') ? all.at(-1) : within.querySelector<HTMLElement>(main) ?? all[0]);
}

/** With a keyboard: a dialog opens with the first field or its main button at hand, and Enter in a field or on a choice does what it is for. */
function Keys({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The library itself goes to the first thing it finds, which is what is behind the dialog.
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!root.current!.contains(at) || !(at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement)) firstFocus(root.current!)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  // The key of a dialog opened over this one also comes here, and is not for it.
  const press = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = event.target as HTMLElement;
    if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing || !root.current!.contains(at) || at.closest('textarea, [role="button"], a')) return;
    const button = root.current!.querySelector<HTMLElement>(main);
    // A field that confirms on its own already did.
    if (!button || !root.current!.isConnected) return;
    event.preventDefault();
    // After what the field itself does with the key.
    setTimeout(() => { if (button.isConnected) button.click(); });
  };
  return <div ref={root} onKeyDown={press} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>{children}</div>;
}
export const Modal = ({ children, ...props }: ModalProps) => <WebModal {...props}><Keys>{children}</Keys></WebModal>;
