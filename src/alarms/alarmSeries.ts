import { alarmSource, type Entry, type EventAlarm } from '../model';

export type AlarmRef = { entry: Entry; alarm: EventAlarm };
export const sourceOf = ({ entry, alarm }: AlarmRef) => alarmSource(entry, alarm);

const samePlace = (a: AlarmRef, b: AlarmRef) => (a.alarm.alarmOffset ?? 0) === (b.alarm.alarmOffset ?? 0) && a.alarm.alarmTime === b.alarm.alarmTime;

/**
 * The alarms that are one for the user: in a series, the same alarm of every day kept apart, also where that day gave it another time,
 * or one with the same lead. Two alarms of one record are never the same.
 */
export function seriesAlarms<T extends AlarmRef>(refs: T[]): T[][] {
  const groups = new Map<string, T[][]>();
  const records = new Map<string, T[]>();
  for (const ref of refs) records.set(ref.entry.id, [...records.get(ref.entry.id) ?? [], ref]);
  // The series itself first: its alarms name the ones of its days.
  const ordered = [...records.values()].sort(([a], [b]) => Number(!!a.entry.icalParentId) - Number(!!b.entry.icalParentId));
  for (const own of ordered) {
    const { entry } = own[0];
    const family = entry.icalParentId ?? entry.id;
    const known = groups.get(family) ?? [];
    groups.set(family, known);
    const joined = new Set<T[]>();
    const join = (ref: T, same: (other: T) => boolean) => {
      const group = known.find(item => !joined.has(item) && item.some(same));
      if (group) { group.push(ref); joined.add(group); }
      return !!group;
    };
    const left = own.filter(ref => !join(ref, other => other.alarm.id === ref.alarm.id));
    for (const ref of left) if (!join(ref, other => samePlace(other, ref))) {
      const group = [ref];
      known.push(group);
      joined.add(group);
    }
  }
  return [...groups.values()].flat();
}
