import { restPart, type Side } from '../protocol/exchangeFormat';
import { database } from './connection';
import { waitingRecords } from './googleQueue';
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

/**
 * What was already waiting when the server opened: while it was away, the phone may have taken everything back and changed the same
 * things. None of it goes to Google until the phone says again who keeps each agenda.
 */
let untold = new Set<string>();
export async function holdEarlierChanges() { untold = new Set(await waitingRecords(await database(), 'server')); }
export const isHeld = (entryId: string) => untold.has(entryId);
export const holdsEarlierChanges = () => untold.size > 0;
/** Whether something was being held. */
export function letEarlierChangesGo() {
  const held = untold.size > 0;
  untold = new Set();
  return held;
}

const ofThisSide = `${sideOf(entryPart('calendar_id'))} = (SELECT side FROM this_side)`;
/** Whether something of this side can go to Google now: what was refused only goes after the user looks at it. */
export async function waitsForGoogle() {
  const rows = await (await database()).getAllAsync<{ id: string }>(`SELECT id FROM entries WHERE (id IN (SELECT entry_id FROM google_outbox WHERE NOT blocked)
    OR json_type(body, '$.googlePush') = 'object' AND coalesce(json_extract(body, '$.googlePush.blocked'), 0) = 0) AND ${ofThisSide}`);
  return rows.some(({ id }) => !isHeld(id));
}

/** Whether the other side keeps an agenda that this account reads or writes. */
export async function accountUsedThere(email: string) {
  const here = await agendasKeptHere();
  const rows = await (await database()).getAllAsync<{ id: string }>('SELECT id FROM google_sources WHERE account_email = ? OR write_email = ?', email, email);
  return rows.some(({ id }) => !here(id));
}
