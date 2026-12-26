import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { googleCalendarAvailable } from '../../core/googleCalendar/access';
import { onGoogleSync, releaseSending, sendQueuedGoogleCreation, syncGoogleCalendars } from '../../core/googleCalendar/sync';

const firstSyncDelay = 3000;
const syncInterval = 120_000;

/** Keeps the Google agendas in step while the app is open. `revision` grows whenever Google may have answered something new. */
export function useGoogleSync(refresh: () => void) {
  const [revision, setRevision] = useState(0);
  const answered = useCallback((changed: boolean) => {
    if (changed) refresh();
    setRevision(value => value + 1);
  }, [refresh]);
  // Whoever asked for the sync, the screens read what it brought.
  useEffect(() => onGoogleSync(answered), [answered]);
  /** Sends the commitments waiting in the Google outbox; a failure leaves them there for the next sync. */
  const sendOutbox = useCallback(() => void sendQueuedGoogleCreation().catch(() => undefined), []);
  useEffect(() => {
    if (!googleCalendarAvailable) return;
    let disposed = false;
    let syncing = false;
    let ready = false;
    const update = () => {
      if (!ready || syncing) return;
      syncing = true;
      void syncGoogleCalendars().catch(() => { if (!disposed) refresh(); }).finally(() => { syncing = false; });
    };
    // The first sync waits for the opening screen to finish reading the phone's own data.
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const first = setTimeout(() => {
      idle = requestIdleCallback(() => {
        ready = true;
        if (AppState.currentState !== 'background') update();
      }, { timeout: 1000 });
    }, firstSyncDelay);
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') update();
      // Out of the app, nobody is about to undo what still waits for that.
      else if (releaseSending()) sendOutbox();
    });
    const poll = setInterval(() => { if (AppState.currentState === 'active') update(); }, syncInterval);
    return () => {
      disposed = true;
      clearTimeout(first);
      if (idle !== undefined) cancelIdleCallback(idle);
      listener.remove(); clearInterval(poll);
    };
  }, [refresh, sendOutbox]);
  const syncNow = useCallback(() => void syncGoogleCalendars().catch(() => undefined), []);
  return { revision, sendOutbox, syncNow };
}
