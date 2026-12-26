import { DateTime } from 'luxon';

/** What one side asks of the other, and what it answers, as they go in JSON: a moment, a map, and a value left out in a list, would not come back the same. */

const mark = '$';
export function toWire(value: unknown): unknown {
  if (value === undefined) return { [mark]: 'nothing' };
  if (DateTime.isDateTime(value)) return { [mark]: 'moment', at: value.toMillis(), zone: value.zoneName };
  if (Array.isArray(value)) return value.map(toWire);
  if (value instanceof Map) return { [mark]: 'map', pairs: toWire([...value]) };
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => item === undefined ? [] : [[key, toWire(item)]]));
}
export function fromWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromWire);
  if (!value || typeof value !== 'object') return value;
  const { [mark]: kind, at, zone, pairs } = value as Record<string, unknown>;
  if (kind === 'nothing') return undefined;
  if (kind === 'moment') return DateTime.fromMillis(at as number, { zone: zone as string });
  if (kind === 'map') return new Map(fromWire(pairs) as [unknown, unknown][]);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromWire(item)]));
}
