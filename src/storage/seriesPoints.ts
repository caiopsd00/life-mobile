import { DateTime } from 'luxon';
import type { GoogleEvent } from '../googleCalendar/types';
import { drawnPoint, type Entry, type RecurrencePoint } from '../model';

export { drawnPoint };
export const pointMs = (point: RecurrencePoint) => typeof point === 'number' ? point : +DateTime.fromISO(point, { zone: 'utc' });
export const googleStartMs = (when?: { date?: string | null; dateTime?: string | null }) =>
  when?.dateTime ? +DateTime.fromISO(when.dateTime) : when?.date ? +DateTime.fromISO(when.date, { zone: 'utc' }) : undefined;

/** Whether the occurrence that started at this point is the first of its series, so that "this and following" is all of it. */
export const startsSeries = (series: Entry, point: RecurrencePoint) => pointMs(drawnPoint(series, point))
  <= (series.allDay ? pointMs(series.startDay) : +DateTime.fromISO(`${series.startDay}T${series.startTime}`, { zone: series.zone }));

/** The start and the rules a series has in Google, or will have there once what waits in the Life arrives. */
export const rulesAhead = ({ googlePush }: Entry, remote: GoogleEvent) =>
  ({ start: googlePush?.fields?.start ?? remote.start!, recurrence: googlePush?.fields?.recurrence ?? remote.recurrence ?? [] });

/**
 * Whether what changed in the series has to reach Google before one of its occurrences: until then Google draws them on other days,
 * under other names, or without the series' new title. Ending the series does not touch the ones before the end.
 */
export function seriesGoesFirst({ googlePush, recurrenceShift, recurrenceRange }: Entry) {
  const { fields = {}, reminders, colorId, blocked } = googlePush ?? {};
  const { recurrence, ...others } = fields;
  const newRule = !recurrenceShift && !!recurrence && recurrenceRange?.before === undefined;
  // A move that Google refused leaves the occurrences where they were there; a new repetition has others.
  return newRule || !blocked && (!!Object.keys(others).length || !!reminders || colorId !== undefined || !!recurrence && recurrenceRange?.before === undefined);
}
