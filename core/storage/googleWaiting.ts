import type * as SQLite from 'expo-sqlite';
import type { Entry, RecurrencePoint } from '../model';

/** Occurrences changed on their own in the Life that Google still keeps inside their series: a sync does not bring them. */
type WaitingOccurrence = { id: string; seriesId: string; eventId: string; point: RecurrencePoint };

/** The ones of an agenda, or of one series of it. */
export const waitingOccurrences = (db: SQLite.SQLiteDatabase, sourceId: string, seriesId?: string) => db.getAllAsync<WaitingOccurrence>(`
  SELECT * FROM (SELECT id, json_extract(body, '$.icalParentId') AS seriesId, json_extract(body, '$.googleEventId') AS eventId,
    json_extract(body, '$.recurrenceId') AS point FROM entries WHERE json_extract(body, '$.googleSource') = ? AND json_type(body, '$.googlePush') = 'object') waiting
  WHERE seriesId IS NOT NULL AND (? IS NULL OR seriesId = ?) AND NOT EXISTS (SELECT 1 FROM google_events g WHERE g.source_id = ? AND g.event_id = waiting.eventId)`,
sourceId, seriesId ?? null, seriesId ?? null, sourceId);

/** A series that leaves these occurrences out, because the Life shows them on their own. */
export const withoutOccurrences = (series: Entry, points: RecurrencePoint[]): Entry => points.length ? { ...series,
  recurrenceRange: { ...series.recurrenceRange, excluded: [...new Set([...(series.recurrenceRange?.excluded ?? []), ...points])] } } : series;
