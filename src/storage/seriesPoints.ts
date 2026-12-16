import { DateTime } from 'luxon';
import type { Entry, RecurrencePoint } from '../model';

export const pointMs = (point: RecurrencePoint) => typeof point === 'number' ? point : +DateTime.fromISO(point, { zone: 'utc' });
export const googleStartMs = (when?: { date?: string | null; dateTime?: string | null }) =>
  when?.dateTime ? +DateTime.fromISO(when.dateTime) : when?.date ? +DateTime.fromISO(when.date, { zone: 'utc' }) : undefined;

/** When the series starts: its first occurrence. */
export const seriesStart = (series: Entry): RecurrencePoint =>
  series.allDay ? series.startDay : +DateTime.fromISO(`${series.startDay}T${series.startTime}`, { zone: series.zone });
