import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../ui';

/**
 * The open editor answers first when the user wants to leave: with the back button or arrow, or by tapping an alarm
 * notification, whose alarm is the `next` screen. True means the editor is asking about unsaved changes or still saving.
 */
export const editorBack: { current?: (next?: () => void) => boolean } = {};

/** Keeps unsaved changes from being lost by accident. `leave` closes the editor and shows the screen that was waiting, or without one the `then` of `leaveFor`. */
export function useUnsavedChanges({ saving, changed, close, what }: {
  saving: boolean; changed: () => boolean; close: () => void; what: string;
}) {
  const [asking, setAsking] = useState<{ next?: () => void }>();
  const waiting = useRef<() => void>(undefined);
  const latest = useRef({ saving, changed, close });
  latest.current = { saving, changed, close };
  const leaveFor = useCallback((then?: () => void) => {
    const next = waiting.current ?? then;
    waiting.current = undefined;
    latest.current.close();
    next?.();
  }, []);
  const leave = useCallback(() => leaveFor(), [leaveFor]);
  const ask = useCallback((next?: () => void) => {
    if (latest.current.saving) {
      // The screen asked for during a save waits for it to end.
      if (next) waiting.current = next;
      return true;
    }
    waiting.current = undefined;
    if (!latest.current.changed()) return false;
    setAsking({ next });
    return true;
  }, []);
  useEffect(() => {
    editorBack.current = ask;
    return () => { if (editorBack.current === ask) editorBack.current = undefined; };
  }, [ask]);
  const dialog = asking && <ConfirmDialog title="Descartar alterações?" description={`As mudanças feitas neste ${what} não foram salvas.`}
    confirmLabel="Descartar" cancelLabel="Continuar editando" danger icon="create-outline"
    // The screen that was waiting takes the place of the editor; closing it first would count, in a review, as going on to the next item.
    close={() => setAsking(undefined)} confirm={asking.next ?? close} />;
  return { leave, leaveFor, ask, dialog };
}
