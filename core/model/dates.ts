import { DateTime, type Zone } from 'luxon';
import type { RecurrencePoint } from './types';

export const dayKey = (d: DateTime) => d.toISODate() ?? '';
export const today = () => dayKey(DateTime.local());
export const civil = (day: string) => DateTime.fromISO(day, { zone: 'UTC' }).startOf('day');
export const zoned = (day: string, time: string, zone: string) => DateTime.fromISO(`${day}T${time}`, { zone });
export const dayDiff = (a: DateTime, b: DateTime) => Math.round(a.diff(b, 'days').days);
/** The days of the week (1 is Monday) this many days later. */
export const laterWeekdays = (weekdays: number[], days: number) => weekdays.map(day => ((day - 1 + days) % 7 + 7) % 7 + 1).sort((a, b) => a - b);
export const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && civil(day).isValid;
export const isTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);

export function shiftWallTime(date: DateTime, milliseconds: number, zone: string | Zone = date.zone) {
  return date.toUTC(0, { keepLocalTime: true }).plus({ milliseconds }).setZone(zone, { keepLocalTime: true });
}

export function recurrenceInstant(point: RecurrencePoint, zone: string) {
  return typeof point === 'number' ? DateTime.fromMillis(point, { zone }) : DateTime.fromISO(point, { zone });
}
