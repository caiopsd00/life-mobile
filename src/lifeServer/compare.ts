import { utf8ToBytes } from '@noble/hashes/utils.js';
import { AppState } from 'react-native';
import { type MirrorKey, type MirrorRange, type MirrorRangeAnswer, mirrored, type MirrorTable, rowsText } from '../../core/protocol/mirrorFormat';
import { readMirrorRows } from '../../core/storage';
import { hashOf } from './backup';

const compared = 200;
/**
 * Goes through the whole database with the server, a few rows at a time between the other things; what differs goes again.
 * `place` takes the server up to what is here, which each group is compared at. Gives how many rows there were, or nothing if it stopped halfway.
 */
export async function compareAll<Place extends { line: string; cursor: number }>(tables: readonly MirrorTable[], place: () => Promise<Place>, ask: (range: MirrorRange & Place) => Promise<MirrorRangeAnswer>) {
  let rows = 0;
  for (const table of tables) {
    let after: MirrorKey | undefined;
    for (let tries = 0, more = true; more;) {
      if (AppState.currentState !== 'active') return;
      const at = await place();
      const found = await readMirrorRows(table, after, compared, at.cursor);
      const upto = found?.length === compared ? mirrored[table].map(column => (found.at(-1) as Record<string, string | number>)[column]) : undefined;
      const columns = found?.length ? Object.keys(found[0]) : [...mirrored[table]];
      const range = found && { ...at, table, after, upto, columns, hash: await hashOf(utf8ToBytes(rowsText(columns, found)) as Uint8Array<ArrayBuffer>) };
      let answer = range && await ask(range);
      if (range && answer && !answer.same && !answer.stale) answer = await ask({ ...range, rows: found });
      // The Life was being written to: the same rows again, a few times.
      if (!found || !answer || answer.stale) { if (++tries > 20) return; continue; }
      tries = 0;
      rows += found.length;
      after = upto;
      more = !!upto;
    }
  }
  return rows;
}
