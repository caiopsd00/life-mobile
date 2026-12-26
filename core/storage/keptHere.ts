import { restPart, type Side } from '../protocol/exchangeFormat';
import { database } from './connection';
import { entryPart, listSides, sideOf } from './sides';

/** What this side reads from Google and writes to it; for the rest, the other one does. */

/** Whether an agenda of Google is kept here; without an id, the ones still to appear. */
export async function agendasKeptHere() {
  const db = await database();
  const { side } = (await db.getFirstAsync<{ side: Side }>('SELECT side FROM this_side'))!;
  const sides = new Map((await listSides(db)).map(item => [item.part, item.side]));
  return (id = restPart) => (sides.get(id) ?? sides.get(restPart) ?? 'phone') === side;
}

/** Whether a record is kept here. One that is not here any more is for this side to say. */
export async function recordKeptHere(id: string) {
  const row = await (await database()).getFirstAsync<{ here: number }>(
    `SELECT ${sideOf(entryPart('calendar_id'))} = (SELECT side FROM this_side) AS here FROM entries WHERE id = ?`, id);
  return row?.here !== 0;
}

/** Whether something waits to go to Google. */
export const waitsForGoogle = async () =>
  !!await (await database()).getFirstAsync("SELECT 1 FROM google_outbox WHERE NOT blocked UNION ALL SELECT 1 FROM entries WHERE json_type(body, '$.googlePush') = 'object' LIMIT 1");

/** Whether the other side keeps an agenda that this account reads or writes. */
export async function accountUsedThere(email: string) {
  const here = await agendasKeptHere();
  const rows = await (await database()).getAllAsync<{ id: string }>('SELECT id FROM google_sources WHERE account_email = ? OR write_email = ?', email, email);
  return rows.some(({ id }) => !here(id));
}
