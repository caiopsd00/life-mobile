import { DateTime } from 'luxon';
import { dayKey } from '../../core/model';

/** "9", "930", "9:30", "9h30" and "09:30" are all half past nine or nine o'clock; anything else is no time. */
export function typedTime(text: string): string | undefined {
  const [, hour, minute = '0'] = /^(\d{1,2})(?:\s*[:h.,]\s*(\d{1,2})?)?$/i.exec(text.trim().replace(/^(\d{1,2})(\d{2})$/, '$1:$2')) ?? [];
  if (hour === undefined || +hour > 23 || +minute > 59) return undefined;
  return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}

/** "3/1", "03/01/27", "030127" and "3-1-2027": without the year, the one that puts it closest to `near`. */
export function typedDay(text: string, near: DateTime<boolean> = DateTime.local()): string | undefined {
  const plain = text.trim();
  const [, day, month, year] = /^(\d{1,2})[/.\-\s](\d{1,2})(?:[/.\-\s](\d{4}|\d{2}))?$/.exec(plain) ?? /^(\d{2})(\d{2})(\d{4}|\d{2})?$/.exec(plain) ?? [];
  if (!day) return undefined;
  const on = (year: number) => DateTime.fromObject({ year, month: +month, day: +day });
  if (year) { const date = on(year.length === 2 ? 2000 + +year : +year); return date.isValid ? dayKey(date) : undefined; }
  const [closest] = [near.year - 1, near.year, near.year + 1].map(on).filter(date => date.isValid)
    .sort((a, b) => Math.abs(+a - +near) - Math.abs(+b - +near));
  return closest && dayKey(closest);
}
