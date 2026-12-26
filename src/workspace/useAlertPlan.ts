import { useCallback, useEffect, useRef, useState } from 'react';
import { configureAlerts } from '../../core/alarms/alarms';
import { takeQuickAlarmsSaved } from '../../core/alarms/plan';
import { alarms } from '../phone/alarms';
import { calendarNotifies, reminderCalendarLabel } from '../../core/model';
import { onceUnwatched } from '../../core/shared/uiSlice';
import type { Overview } from '../../core/storage';

/** Whether two readings of the agenda give Android the same plan of alerts. */
const samePlan = (a: Overview, b: Overview) => a.revision === b.revision && a.zone === b.zone && a.calendars.length === b.calendars.length
  && a.calendars.every((calendar, index) => calendar.id === b.calendars[index].id && calendar.mode === b.calendars[index].mode
    && calendarNotifies(calendar) === calendarNotifies(b.calendars[index])
    && reminderCalendarLabel(calendar) === reminderCalendarLabel(b.calendars[index]));

/** Keeps Android with the plan of alerts of what the agenda has now; a failure stays in `error` until a plan gets through. */
export function useAlertPlan(data: Overview | undefined, refresh: () => void) {
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const last = useRef<{ data: Overview; attempt: number; done: Promise<void> }>(null);
  /** `always`: also with the agenda as Android has it, for what it does not tell, as the orders of the computer for the alarms. */
  const send = useCallback((next: Overview, always = false) => {
    if (!alarms) return;
    const previous = last.current;
    if (!always && previous?.attempt === attempt && samePlan(previous.data, next)) return previous.done;
    const done = configureAlerts().then(() => {
      if (takeQuickAlarmsSaved()) refresh();
      if (last.current?.done === done) setError(undefined);
    }).catch(() => {
      if (last.current?.done !== done) return;
      last.current = null;
      setError('Os dados estão salvos. O Android não confirmou os alertas. Tente armá-los novamente.');
    });
    last.current = { data: next, attempt, done };
    return done;
  }, [refresh, attempt]);
  /** Sends the plan again even if the agenda is the same. */
  const resend = useCallback(() => setAttempt(value => value + 1), []);
  const startup = useRef(true);
  useEffect(() => {
    if (!data || !alarms) return;
    // Android keeps the last plan while the first screen reads its local alarms.
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const go = () => { startup.current = false; void send(data); };
    const plan = () => { idle = requestIdleCallback(go, { timeout: 1000 }); };
    const timer = startup.current ? setTimeout(plan, 2500) : undefined;
    if (!timer) plan();
    const cancel = () => { clearTimeout(timer); if (idle !== undefined) cancelIdleCallback(idle); };
    // The phone locked right after a change must not stay with the plan from before it.
    const forget = onceUnwatched(() => { cancel(); go(); });
    return () => { forget(); cancel(); };
  }, [data, send]);
  return { error, setError, send, resend };
}
