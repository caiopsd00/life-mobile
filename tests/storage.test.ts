import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { freshEntry, type Calendar } from '../src/model';

const opened = vi.hoisted(() => ({ folder: '', connections: [] as DatabaseSync[] }));

vi.mock('expo-file-system', () => ({
  File: class {
    constructor(_directory: string, private readonly name: string) {}
    get exists() { return existsSync(join(opened.folder, this.name)); }
  },
}));

vi.mock('expo-sqlite', () => ({
  defaultDatabaseDirectory: 'unused-in-test',
  async backupDatabaseAsync({ sourceDatabase, destDatabase }: { sourceDatabase: { db: DatabaseSync }; destDatabase: { path: string } }) {
    await backup(sourceDatabase.db, destDatabase.path);
  },
  async openDatabaseAsync(name: string, options: { useNewConnection?: boolean }) {
    expect(options.useNewConnection).toBe(true);
    const path = join(opened.folder, name);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    opened.connections.push(db);
    return {
      db, path,
      async execAsync(sql: string) { db.exec(sql); },
      async getFirstAsync(sql: string, ...params: SQLInputValue[]) { return db.prepare(sql).get(...params); },
      async getAllAsync(sql: string, ...params: SQLInputValue[]) { return db.prepare(sql).all(...params); },
      async runAsync(sql: string, ...params: SQLInputValue[]) { return db.prepare(sql).run(...params); },
      async prepareAsync(sql: string) {
        const statement = db.prepare(sql);
        return { async executeAsync(...params: SQLInputValue[]) { return statement.run(...params); }, async finalizeAsync() {} };
      },
      async withTransactionAsync(operation: () => Promise<void>) {
        db.exec('BEGIN;');
        try { await operation(); db.exec('COMMIT;'); }
        catch (error) { db.exec('ROLLBACK;'); throw error; }
      },
      async closeAsync() { db.close(); },
    };
  },
}));

let folder: string | undefined;
function setup() {
  vi.resetModules();
  folder = mkdtempSync(join(tmpdir(), 'life-db-'));
  opened.folder = folder;
  return import('../src/storage');
}

afterEach(() => {
  for (const db of opened.connections.splice(0)) if (db.isOpen) db.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

const calendar: Calendar = { id: 'local', name: 'Local', mode: 'silent', color: '#ffffff', visible: true };

it('rejeita vínculo inválido, reverte a sincronização inteira e continua processando a fila', async () => {
  const storage = await setup();
  await storage.saveCalendar(calendar);
  const valid = freshEntry('valid', calendar.id, '2027-01-01');
  const invalid = { ...valid, id: 'bad', calendarId: 'absent' };
  const source = { id: 'remote', email: 'fixture@example.com', rank: 1, token: 'cursor' };
  const snapshot = storage.saveGoogleSource(source, { ...calendar, id: 'projected' }, { events: [], entries: [valid, invalid] });
  await expect(Promise.allSettled([snapshot, storage.saveEntry({ ...valid, id: 'saved' })])).resolves.toMatchObject([
    { status: 'rejected', reason: { message: expect.stringMatching(/FOREIGN KEY/) } }, { status: 'fulfilled' },
  ]);
  await expect(storage.listGoogleSources()).resolves.toEqual([]);
  expect((await storage.loadData()).entries.map(entry => entry.id)).toEqual(['saved']);
  await expect(storage.deleteCalendar(calendar.id)).rejects.toThrow(/FOREIGN KEY/);
  expect(opened.connections[0].prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(opened.connections[1].prepare('PRAGMA query_only').get()?.query_only).toBe(1);
});

it('conserva o compromisso sem agenda ao recuperar um vínculo órfão legado', async () => {
  let storage = await setup();
  await storage.saveCalendar(calendar);
  const entry = freshEntry('original', calendar.id, '2027-01-01');
  await storage.saveEntry(entry);
  const writer = opened.connections[0];
  writer.exec('PRAGMA foreign_keys = OFF; DELETE FROM calendars; PRAGMA user_version = 10;');
  vi.resetModules();
  storage = await import('../src/storage');
  const { entries } = await storage.loadData();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'original', calendarId: null, startDay: '2027-01-01' });
  expect(opened.connections[1].prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('copies an existing SQLite database to the renamed file on first opening only', async () => {
  let storage = await setup();
  const legacy = new DatabaseSync(join(opened.folder, 'vida.db'));
  legacy.exec(`CREATE TABLE calendars(id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE entries(id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
    CREATE INDEX entries_calendar_id ON entries(calendar_id);
    PRAGMA user_version = 1;`);
  const entry = freshEntry('previous-event', calendar.id, '2027-01-01');
  legacy.prepare('INSERT INTO calendars VALUES (?, ?)').run(calendar.id, JSON.stringify(calendar));
  legacy.prepare('INSERT INTO entries VALUES (?, ?, ?)').run(entry.id, calendar.id, JSON.stringify(entry));
  legacy.close();

  expect((await storage.loadData()).entries.map(item => item.id)).toEqual(['previous-event']);
  await storage.deleteEntry(entry.id);
  vi.resetModules();
  storage = await import('../src/storage');
  expect((await storage.loadData()).entries).toEqual([]);
  expect(existsSync(join(opened.folder, 'life.db'))).toBe(true);
});
