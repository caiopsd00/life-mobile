// SQLite indexes these expressions directly so every write path, including imports and sync,
// updates queryable fields in the same transaction as the canonical event JSON.
const field = (name: string) => `json_extract(body, '$.${name}')`;
export const entryKind = field('kind');
export const entryMode = field('mode');
export const entryParent = field('icalParentId');
const entryStart = field('startDay');
const entryEnd = `CASE WHEN ${entryKind} = 'alarm' THEN ${entryStart}
  ELSE max(${entryStart}, coalesce(${field('endDay')}, ${entryStart})) END`;
export const entrySeries = `(coalesce(${field('frequency')}, 'none') <> 'none'
  OR (${field('icalSchedule')} IS NOT NULL AND coalesce(${field('icalSeries')}, 1) <> 0)
  OR ${field('recurrenceRange')} IS NOT NULL OR ${field('recurrenceShift')} IS NOT NULL)`;
const timelineDirect = `${field('includeInTimeline')} = 1`;
const timelineInherited = `${field('includeInTimeline')} IS NULL AND ${entryParent} IS NOT NULL`;

export const entryQueryIndexes = `
  CREATE INDEX IF NOT EXISTS entries_window ON entries (${entryEnd}, ${entryStart}) WHERE NOT ${entrySeries};
  CREATE INDEX IF NOT EXISTS entries_series ON entries (${entryStart}) WHERE ${entrySeries};
  CREATE INDEX IF NOT EXISTS entries_parent ON entries (${entryParent});
  CREATE INDEX IF NOT EXISTS entries_alarm_kind ON entries (${entryKind}) WHERE ${entryKind} = 'alarm';
  CREATE INDEX IF NOT EXISTS entries_alert_mode ON entries (${entryMode}) WHERE ${entryMode} IN ('alarm', 'notification', 'inherit');
  CREATE INDEX IF NOT EXISTS entries_timeline ON entries (${entryStart}) WHERE ${timelineDirect};
  CREATE INDEX IF NOT EXISTS google_event_parent ON google_events (source_id, json_extract(body, '$.recurringEventId'));
  CREATE INDEX IF NOT EXISTS google_event_uid ON google_events (source_id, trim(json_extract(body, '$.iCalUID')));
`;

export const ordinaryWindow = `NOT ${entrySeries} AND ${entryEnd} >= ? AND ${entryStart} <= ?`;
// These id lists are only used inside IN (...), so UNION ALL is enough and lets
// SQLite read each branch from its own index instead of sorting the whole set.
// `+id` keeps the parent lookup on entries_parent.
export const timelineIds = `SELECT id FROM entries WHERE ${timelineDirect}
  UNION ALL SELECT id FROM entries WHERE ${timelineInherited} AND ${entryParent} IN (
    SELECT +id FROM entries WHERE ${timelineDirect} AND ${field('icalSeries')} = 1
  )`;
const alerts = (modes: string) => `(${entryMode} IN (${modes})
  OR (${entryMode} = 'inherit' AND calendar_id IN (SELECT id FROM calendars WHERE json_extract(body, '$.mode') IN (${modes}))))`;
/**
 * Every clock alarm, every series that alerts, and the single commitments that did not end before a day. The second value
 * is a JSON list of those whose alarm stays though they ended.
 */
const alertIds = (modes: string) => `SELECT id FROM entries WHERE ${entryKind} = 'alarm'
  UNION ALL SELECT id FROM entries WHERE NOT ${entrySeries} AND ${entryEnd} >= ? AND ${alerts(modes)}
  UNION ALL SELECT id FROM entries WHERE ${entrySeries} AND ${alerts(modes)}
  UNION ALL SELECT id FROM entries WHERE id IN (SELECT value FROM json_each(?)) AND ${alerts("'alarm'")}`;
export const alarmIds = alertIds("'alarm'");
export const alarmAndReminderIds = alertIds("'alarm', 'notification'");
const onEntry = (sql: string) => sql.replaceAll('json_extract(body,', 'json_extract(e.body,');
export const entryParentOnE = onEntry(entryParent);
export const entrySeriesOnE = onEntry(entrySeries);
export const entryEndOnE = onEntry(entryEnd);
