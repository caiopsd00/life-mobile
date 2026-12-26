import { readMirrorBatch } from '../../core/storage';
import { mirrorTables } from '../../core/protocol/mirrorFormat';
import { compareAll } from './compare';
import { phoneNow } from './phoneNow';
import { compareRows, finishComparing, sendChanges } from './serverApi';

/** Rows in each request: an item has some 3 KB, and the server takes up to 4 MB. */
export const rowsAtOnce = 400;
export const largest = 3_000_000;

/** What the server has of this database, as it last said: the first request of each opening of the app only asks. */
let known: { line: string; cursor: number } | undefined;
let toldPhone = '';

/**
 * Takes the server up to what the database has now, while the phone keeps all of it. `greet`: says that the phone is here even with
 * nothing new. Gives whether the server wants the two compared, and whether from now on they go on together (`exchange`).
 */
export async function sendMirror(address: string, greet = false): Promise<{ check?: boolean; exchange?: boolean }> {
  let limit = rowsAtOnce;
  let refused = 0;
  for (;;) {
    const batch = await readMirrorBatch(known?.cursor ?? -1, limit);
    if (known?.line !== batch.line && batch.from >= 0) { known = undefined; continue; }
    if (batch.from < 0) known = undefined;
    const phone = batch.last ? await phoneNow() : undefined;
    const now = JSON.stringify(phone);
    if (phone && now !== toldPhone) batch.phone = phone;
    if (batch.last && !batch.changes.length && !batch.phone && !greet) return {};
    if (limit > 1 && JSON.stringify(batch).length > largest) { limit = Math.ceil(limit / 4); continue; }
    const { cursor, check, exchange } = await sendChanges(address, batch);
    if (exchange) return { exchange };
    // An answer that got lost, or a server that started over: it says from where to go on.
    if (cursor !== batch.to && ++refused > 3) throw new Error('O servidor não acompanhou o celular.');
    known = { line: batch.line, cursor };
    if (cursor !== batch.to || !batch.last) continue;
    if (phone) toldPhone = now;
    return { check };
  }
}

export async function compareMirror(address: string) {
  const rows = await compareAll(mirrorTables, async () => { await sendMirror(address); return known!; }, range => compareRows(address, range));
  if (rows !== undefined) await finishComparing(address, known!.line, rows);
}
