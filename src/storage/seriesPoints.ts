import { DateTime } from 'luxon';
import type { GoogleEvent } from '../googleCalendar/types';
import type { Entry, RecurrencePoint } from '../model';

export { drawnPoint } from '../model';
export const pointMs = (point: RecurrencePoint) => typeof point === 'number' ? point : +DateTime.fromISO(point, { zone: 'utc' });
export const googleStartMs = (when?: { date?: string | null; dateTime?: string | null }) =>
  when?.dateTime ? +DateTime.fromISO(when.dateTime) : when?.date ? +DateTime.fromISO(when.date, { zone: 'utc' }) : undefined;

/** When the series starts: its first occurrence. */
export const seriesStart = (series: Entry): RecurrencePoint =>
  series.allDay ? series.startDay : +DateTime.fromISO(`${series.startDay}T${series.startTime}`, { zone: series.zone });

/** The start and the rules a series has in Google, or will have there once what waits in the Life arrives. */
export const rulesAhead = ({ googlePush }: Entry, remote: GoogleEvent) =>
  ({ start: googlePush?.fields?.start ?? remote.start!, recurrence: googlePush?.fields?.recurrence ?? remote.recurrence ?? [] });
