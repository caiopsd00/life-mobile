import { database, writeTransaction } from './connection';

export async function readAgendaGridBlock(key: string, revision: number) {
  const row = await (await database()).getFirstAsync<{ body: string }>(
    'SELECT body FROM agenda_grid_cache WHERE key = ? AND revision = ?', key, revision);
  return row?.body;
}

export async function saveAgendaGridBlock(key: string, revision: number, body: string) {
  // A dense block is still usable in memory. Bound the copy kept on disk.
  if (body.length > 256_000) return;
  await writeTransaction(async db => {
    await db.runAsync(`INSERT INTO agenda_grid_cache (key, revision, saved_at, body)
      SELECT ?, ?, ?, ? WHERE ? = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'), 0)
      ON CONFLICT(key) DO UPDATE SET revision = excluded.revision, saved_at = excluded.saved_at, body = excluded.body`,
    key, revision, Date.now(), body, revision);
    await db.runAsync(`DELETE FROM agenda_grid_cache WHERE key IN (
      SELECT key FROM agenda_grid_cache ORDER BY saved_at DESC, rowid DESC LIMIT -1 OFFSET 10
    )`);
  });
}
