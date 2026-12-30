import type { Side } from '../protocol/exchangeFormat';
import type { Database } from './database';
import { entryPart, sideOf } from './sides';

/** The records with something still to go to Google; `side`: only the ones that side keeps. */
export const waitingRecords = async (db: Database, side?: Side) => (await db.getAllAsync<{ id: string }>(`SELECT id FROM entries
  WHERE (json_type(body, '$.googlePush') = 'object' OR id IN (SELECT entry_id FROM google_outbox)) ${side ? `AND ${sideOf(entryPart('calendar_id'))} = '${side}'` : ''}`)).map(({ id }) => id);

const these = 'IN (SELECT value FROM json_each(?))';
/**
 * What these records still had to send does not go: it may have gone since, or been changed there. A new event stays in the Life, linked
 * to the one Google may have by now; a changed one takes what Google has, which is read whole again, and keeps the color and the
 * alerts that are only of the Life. The new part of a split series counts as Google's: without it there, the series goes on whole
 * and the part leaves. Only the question of where a moved event is stays, as it is only read.
 */
const forget = [
  `UPDATE entries SET body = json_set(body, '$.googleSource', (SELECT source_id FROM google_creations WHERE entry_id = entries.id)) WHERE id IN (
    SELECT o.entry_id FROM entries s, json_each(s.body, '$.googlePush.after') part JOIN google_outbox o ON o.entry_id = part.value WHERE s.id ${these} AND json_type(s.body, '$.googlePush') = 'object')`,
  `UPDATE entries SET body = json_remove(body, '$.googleMeetStatus') WHERE id IN (SELECT entry_id FROM google_outbox WHERE entry_id ${these}) AND json_extract(body, '$.googleSource') IS NULL`,
  `DELETE FROM google_outbox WHERE entry_id ${these}`,
  `UPDATE entries SET body = json_set(body, '$.color', '') WHERE id ${these} AND json_type(body, '$.googlePush.colorId') IS NOT NULL`,
  `UPDATE entries SET body = json_set(body, '$.googleAlertOverride', json('false')) WHERE id ${these} AND json_type(body, '$.googlePush.reminders') IS NOT NULL AND json_extract(body, '$.googleAlertOverride') IS NOT 1`,
  `UPDATE entries SET body = json_set(body, '$.googlePush', json_object('moving', json_extract(body, '$.googlePush.moving'))) WHERE id ${these} AND json_type(body, '$.googlePush') = 'object'`,
  `UPDATE entries SET body = json_remove(body, '$.googlePush') WHERE id ${these} AND json_type(body, '$.googlePush') = 'object' AND json_extract(body, '$.googlePush.moving') IS NULL`,
];
export async function forgetGoogleQueue(db: Database, records: string[]) {
  for (const statement of forget) await db.runAsync(statement, JSON.stringify(records));
}
/** The agendas a side keeps are read whole again, and the ones that were missing are counted as missing from now on. */
export const readAgain = (db: Database, side: Side) =>
  db.runAsync(`UPDATE google_sources SET sync_token = NULL, missing_since = NULL WHERE ${sideOf('google_sources.id')} = ?`, side);
