import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { googleCalendarAvailable } from '../googleCalendar/access';
import { sendQueuedGoogleCreation, syncGoogleCalendars } from '../googleCalendar/sync';

const firstSyncDelay = 3000;
const syncInterval = 120_000;

/** Keeps the Google agendas in step while the app is open. `revision` grows whenever Google may have answered something new. */
export function useGoogleSync(refresh: () => void) {
  const [revision, setRevision] = useState(0);
  const answered = useCallback((changed: boolean) => {
    if (changed) refresh();
    setRevision(value => value + 1);
  }, [refresh]);
  useEffect(() => {
    if (!googleCalendarAvailable) return;
    let disposed = false;
    let syncing = false;
    let ready = false;
    const update = () => {
      if (!ready || syncing) return;
      syncing = true;
      void syncGoogleCalendars().then(result => {
        if (!disposed && result.accounts) answered(result.changed);
      }).catch(() => { if (!disposed) refresh(); }).finally(() => { syncing = false; });
    };
    // The first sync waits for the opening screen to finish reading the phone's own data.
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const first = setTimeout(() => {
      idle = requestIdleCallback(() => {
        ready = true;
        if (AppState.currentState !== 'background') update();
      }, { timeout: 1000 });
    }, firstSyncDelay);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') update(); });
    const poll = setInterval(() => { if (AppState.currentState === 'active') update(); }, syncInterval);
    return () => {
      disposed = true;
      clearTimeout(first);
      if (idle !== undefined) cancelIdleCallback(idle);
      listener.remove(); clearInterval(poll);
    };
  }, [refresh, answered]);
  /** Sends the commitments waiting in the Google outbox; a failure leaves them there for the next sync. */
  const sendOutbox = useCallback(() => void sendQueuedGoogleCreation().then(result => answered(result.changed)).catch(() => undefined), [answered]);
  const syncNow = useCallback(() => void syncGoogleCalendars().then(result => answered(result.changed)).catch(() => undefined), [answered]);
  return { revision, sendOutbox, syncNow };
}
