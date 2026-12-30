import type { Database } from './database';
import type { Calendar } from '../model';
import { entryQueryIndexes } from './entryQueries';
import { forgetColumns } from './rows';
import { noteTouched } from './sides';

type Migration = (db: Database) => Promise<unknown>;

/**
 * One step per version of the database: the first creates version 1. A step that was released never changes; a new one goes at the end.
 * One that gives a column to a table both sides have, or creates such a table, calls `noteChanges` for it, before filling it.
 */
export const migrations: Migration[] = [
  // 1
  async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS calendars (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY NOT NULL, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS entries_calendar_id ON entries(calendar_id);`);
  },
  // 2
  async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS google_accounts (email TEXT PRIMARY KEY NOT NULL, synced_at INTEGER, problem TEXT);
      CREATE TABLE IF NOT EXISTS google_sources (id TEXT PRIMARY KEY NOT NULL, account_email TEXT NOT NULL, rank INTEGER NOT NULL, sync_token TEXT);
      CREATE TABLE IF NOT EXISTS google_events (source_id TEXT NOT NULL, event_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (source_id, event_id));
      CREATE INDEX IF NOT EXISTS entries_google_source ON entries (json_extract(body, '$.googleSource'));`);
  },
  // 3
  async db => {
    await db.execAsync(`ALTER TABLE google_accounts ADD COLUMN can_create INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE google_sources ADD COLUMN write_email TEXT;
      CREATE TABLE google_creations (source_id TEXT NOT NULL, remote_id TEXT NOT NULL, entry_id TEXT NOT NULL UNIQUE,
        confirmed INTEGER NOT NULL DEFAULT 0, canonical_id TEXT, PRIMARY KEY (source_id, remote_id));
      CREATE TABLE google_outbox (entry_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL,
        attempted INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, problem TEXT);`);
  },
  // 4
  async db => {
    await db.execAsync(`CREATE TABLE entries_v4 (id TEXT PRIMARY KEY NOT NULL, calendar_id TEXT REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
      INSERT INTO entries_v4 (id, calendar_id, body)
        SELECT e.id, c.id, CASE WHEN e.calendar_id IS NOT NULL AND c.id IS NULL
        THEN json_set(e.body, '$.calendarId', NULL) ELSE e.body END
        FROM entries e LEFT JOIN calendars c ON c.id = e.calendar_id;
      DROP TABLE entries;
      ALTER TABLE entries_v4 RENAME TO entries;
      CREATE INDEX entries_calendar_id ON entries(calendar_id);
      CREATE INDEX entries_google_source ON entries (json_extract(body, '$.googleSource'));`);
    const presets = await db.getAllAsync<{ id: string; body: string }>(`SELECT id, body FROM calendars
      WHERE id = 'alarms' OR (json_extract(body, '$.googleSource') IS NULL AND (
        (id = 'personal' AND json_extract(body, '$.name') = 'Pessoal') OR
        (id = 'work' AND json_extract(body, '$.name') = 'Trabalho')
      ))`);
    for (const { id, body } of presets) {
      const calendar = JSON.parse(body) as Calendar;
      await db.runAsync(`UPDATE entries SET calendar_id = NULL, body = json_set(body, '$.calendarId', NULL, '$.mode',
        CASE json_extract(body, '$.mode') WHEN 'inherit' THEN ? ELSE json_extract(body, '$.mode') END,
        '$.color', COALESCE(NULLIF(json_extract(body, '$.color'), ''), ?))
        WHERE calendar_id = ?`, calendar.mode, calendar.color, id);
      await db.runAsync('DELETE FROM calendars WHERE id = ?', id);
    }
  },
  // 5
  async db => {
    await db.execAsync(`CREATE TABLE agenda_entry_changes (
      revision INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE);`);
    for (const [table, column] of [['entries', 'id'], ['google_outbox', 'entry_id']]) {
      for (const [operation, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
        await db.execAsync(`CREATE TRIGGER agenda_change_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table}
          BEGIN
            DELETE FROM agenda_entry_changes WHERE id = ${row}.${column};
            INSERT INTO agenda_entry_changes (id) VALUES (${row}.${column});
          END;`);
      }
    }
  },
  // 6
  async db => {
    await db.execAsync(`ALTER TABLE google_sources ADD COLUMN primary_account_email TEXT;`);
  },
  // 7
  async db => {
    await db.execAsync(`UPDATE entries SET body = json_remove(body, '$.purpose')
      WHERE json_type(body, '$.purpose') IS NOT NULL;`);
  },
  // 8
  async db => {
    // Rebuild the Google cache with conference details before modifying existing conferences.
    await db.execAsync(`ALTER TABLE google_sources ADD COLUMN meet_supported INTEGER NOT NULL DEFAULT 0;
      UPDATE google_sources SET sync_token = NULL;`);
  },
  // 9
  async db => {
    await db.execAsync(`CREATE TABLE display_settings (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);`);
  },
  // 10
  async db => {
    await db.execAsync(`ALTER TABLE google_accounts ADD COLUMN contacts_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE google_accounts ADD COLUMN directory_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE google_sources ADD COLUMN reminder_defaults TEXT;
      ALTER TABLE google_outbox ADD COLUMN invite_email TEXT;
      UPDATE google_sources SET sync_token = NULL;`);
  },
  // 11
  async db => {
    // Preserve any event whose calendar was previously deleted without enforcement.
    await db.execAsync(`UPDATE entries SET calendar_id = NULL, body = json_set(body, '$.calendarId', NULL)
      WHERE calendar_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM calendars WHERE calendars.id = entries.calendar_id);`);
    if (await db.getFirstAsync('PRAGMA foreign_key_check')) throw new Error('O banco tem vínculos inválidos.');
  },
  // 12
  async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS assistant_memory (
      profile TEXT NOT NULL, account TEXT NOT NULL, summary TEXT NOT NULL, through_id INTEGER NOT NULL,
      PRIMARY KEY (profile, account)
    );
    CREATE TABLE IF NOT EXISTS assistant_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile TEXT NOT NULL, account TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assistant_messages_by_chat ON assistant_messages (profile, account, id);`);
  },
  // 13
  async db => {
    await db.execAsync(entryQueryIndexes);
  },
  // 14
  async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS agenda_grid_cache (
      key TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, saved_at INTEGER NOT NULL, body TEXT NOT NULL);`);
  },
  // 15
  async db => {
    // Agendas no longer carry an alert behavior. Commitments that followed it keep it as their own.
    await db.runAsync(`UPDATE entries SET body = json_set(body, '$.mode', (SELECT json_extract(c.body, '$.mode') FROM calendars c WHERE c.id = entries.calendar_id))
      WHERE json_extract(body, '$.mode') = 'inherit' AND calendar_id IS NOT NULL
        AND (SELECT json_extract(c.body, '$.mode') FROM calendars c WHERE c.id = entries.calendar_id) IN ('notification', 'alarm')`);
    await db.runAsync(`UPDATE calendars SET body = json_set(body, '$.mode', 'silent') WHERE json_extract(body, '$.mode') <> 'silent'`);
    // Calendars read from .ics files are copies: new commitments go to Google or to agendas created in the Life.
    await db.runAsync(`UPDATE calendars SET body = json_set(body, '$.imported', json('true'))
      WHERE json_extract(body, '$.googleSource') IS NULL AND EXISTS (SELECT 1 FROM entries e
        WHERE e.calendar_id = calendars.id AND json_extract(e.body, '$.icalSchedule') IS NOT NULL)`);
  },
  // 16
  async db => {
    // Reads every Google event again to learn who may change it: the organizer's own copy and Google's lock.
    await db.execAsync('UPDATE google_sources SET sync_token = NULL;');
  },
  // 17
  async db => {
    // The cost of each answer, kept apart from the conversation so that "Nova" never erases what was spent.
    await db.execAsync(`CREATE TABLE IF NOT EXISTS assistant_costs (
      profile TEXT NOT NULL, account TEXT NOT NULL, message_id INTEGER NOT NULL, at INTEGER NOT NULL, model TEXT, total REAL,
      PRIMARY KEY (profile, account, message_id)
    );
    INSERT OR IGNORE INTO assistant_costs SELECT profile, account, id, at, json_extract(body, '$.cost.model'), json_extract(body, '$.cost.total')
      FROM assistant_messages WHERE json_type(body, '$.cost') IS NOT NULL;`);
  },
  // 18
  async db => {
    // Every sync asks each agenda for its changes that wait for Google: almost always none, among thousands of events.
    await db.execAsync(`CREATE INDEX IF NOT EXISTS entries_google_push ON entries (json_extract(body, '$.googleSource')) WHERE json_type(body, '$.googlePush') = 'object';`);
  },
  // 19
  async db => {
    // Since when an agenda is out of its account's list, for the Life to be sure before it drops the copy. And every event is
    // read again: its description as text, and what the new part of a split series takes along.
    await db.execAsync(`ALTER TABLE google_sources ADD COLUMN missing_since INTEGER;
      UPDATE google_sources SET sync_token = NULL;`);
  },
  // 20
  async db => {
    // What the user is writing to the Assistant and the choices in its cards, for when Android closes the app.
    await db.execAsync(`CREATE TABLE IF NOT EXISTS assistant_drafts (
      profile TEXT NOT NULL, account TEXT NOT NULL, message TEXT, cards TEXT, PRIMARY KEY (profile, account));`);
  },
  // 21
  async db => {
    // The paid decorations deleted straight in Google Agenda, until the user says whether their money stays in the revenue.
    await db.execAsync(`CREATE TABLE IF NOT EXISTS decoration_removals (code TEXT PRIMARY KEY NOT NULL, source_id TEXT NOT NULL, event_id TEXT NOT NULL,
      title TEXT NOT NULL, day TEXT NOT NULL, confirmed INTEGER NOT NULL);`);
  },
  // 22
  async db => {
    // The review left halfway in each screen.
    await db.execAsync('CREATE TABLE IF NOT EXISTS review_progress (screen TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);');
  },
  // 23
  async db => {
    // What the user has not saved in the open editor, for when Android closes the app. `saving`: the last change to any record when
    // its save began, to tell whether it went through.
    await db.execAsync('CREATE TABLE IF NOT EXISTS editor_drafts (profile TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, saving INTEGER);');
  },
  // 24
  async db => {
    // The last change to each row the server also keeps (`mirrorFormat.ts`), numbered in order, beginning with the ones that are
    // here now. And what tells this database from any other.
    await db.execAsync(`CREATE TABLE IF NOT EXISTS mirror_line (id TEXT NOT NULL);
      INSERT INTO mirror_line SELECT lower(hex(randomblob(16))) WHERE NOT EXISTS (SELECT 1 FROM mirror_line);
      CREATE TABLE IF NOT EXISTS mirror_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, key TEXT NOT NULL, UNIQUE (tbl, key));`);
    const keys = {
      calendars: ['id'], entries: ['id'], google_accounts: ['email'], google_sources: ['id'], google_events: ['source_id', 'event_id'],
      google_creations: ['source_id', 'remote_id'], google_outbox: ['entry_id'], display_settings: ['id'],
      assistant_messages: ['id'], assistant_memory: ['profile', 'account'], assistant_costs: ['profile', 'account', 'message_id'],
      decoration_removals: ['code'], review_progress: ['screen'],
    };
    // Written again as they were, the ones there are thousands of do not have to go again.
    const same: Record<string, string> = { entries: 'WHEN (OLD.calendar_id, OLD.body) IS NOT (NEW.calendar_id, NEW.body)', google_events: 'WHEN OLD.body IS NOT NEW.body' };
    for (const [table, columns] of Object.entries(keys)) {
      const key = (row: string) => `json_array(${columns.map(column => `${row}${column}`).join(', ')})`;
      const note = (row: string) => `DELETE FROM mirror_changes WHERE tbl = '${table}' AND key = ${key(row)};
        INSERT INTO mirror_changes (tbl, key) VALUES ('${table}', ${key(row)});`;
      await db.execAsync(`INSERT OR IGNORE INTO mirror_changes (tbl, key) SELECT '${table}', ${key('')} FROM ${table};
        CREATE TRIGGER IF NOT EXISTS mirror_${table}_insert AFTER INSERT ON ${table} BEGIN ${note('NEW.')} END;
        CREATE TRIGGER IF NOT EXISTS mirror_${table}_delete AFTER DELETE ON ${table} BEGIN ${note('OLD.')} END;
        CREATE TRIGGER IF NOT EXISTS mirror_${table}_update AFTER UPDATE ON ${table} ${same[table] ?? ''} BEGIN ${note('NEW.')} END;
        CREATE TRIGGER IF NOT EXISTS mirror_${table}_moved AFTER UPDATE OF ${columns.join(', ')} ON ${table} WHEN ${key('OLD.')} <> ${key('NEW.')} BEGIN ${note('OLD.')} END;`);
    }
  },
  // 25
  async db => {
    // Who keeps each part of the Life, and what the phone and the server have of each other (`sides.ts`). Until something is
    // passed to the server nothing of this is used, and everything goes on being the phone's.
    await db.execAsync(`CREATE TABLE IF NOT EXISTS this_side (side TEXT NOT NULL, noting INTEGER NOT NULL);
      INSERT INTO this_side SELECT 'phone', 0 WHERE NOT EXISTS (SELECT 1 FROM this_side);
      CREATE TABLE IF NOT EXISTS sides (part TEXT PRIMARY KEY NOT NULL, side TEXT NOT NULL CHECK (side IN ('phone', 'server')),
        epoch INTEGER NOT NULL, known INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS touched (tbl TEXT NOT NULL, key TEXT NOT NULL, before TEXT, PRIMARY KEY (tbl, key));
      CREATE TABLE IF NOT EXISTS asked (id INTEGER PRIMARY KEY AUTOINCREMENT, rows TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS refused (id INTEGER PRIMARY KEY, text TEXT NOT NULL, rows TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS handed (at INTEGER NOT NULL, id TEXT NOT NULL, former TEXT);
      CREATE TABLE IF NOT EXISTS other_side (line TEXT PRIMARY KEY NOT NULL, cursor INTEGER NOT NULL, asked INTEGER NOT NULL, heard INTEGER NOT NULL, told TEXT);
      CREATE VIEW IF NOT EXISTS google_writers AS SELECT k.id AS source_id, k.write_email AS email,
          CASE k.side WHEN 'server' THEN 1 ELSE a.can_create AND (SELECT side FROM this_side) = 'phone' END AS can_create
        FROM (SELECT id, write_email, coalesce((SELECT side FROM sides WHERE part = id), (SELECT side FROM sides WHERE part = '*'), 'phone') AS side
          FROM google_sources WHERE write_email IS NOT NULL) k
        LEFT JOIN google_accounts a ON a.email = k.write_email WHERE k.side = 'server' OR a.email IS NOT NULL;`);
    // An event that went to another agenda, equal in all the rest, was noted only as gone from the one it left.
    for (const [table, columns] of [['entries', ['id']], ['google_events', ['source_id', 'event_id']]] as const) {
      const key = (row: string) => `json_array(${columns.map(column => `${row}${column}`).join(', ')})`;
      const note = (row: string) => `DELETE FROM mirror_changes WHERE tbl = '${table}' AND key = ${key(row)}; INSERT INTO mirror_changes (tbl, key) VALUES ('${table}', ${key(row)});`;
      await db.execAsync(`DROP TRIGGER IF EXISTS mirror_${table}_moved;
        CREATE TRIGGER mirror_${table}_moved AFTER UPDATE OF ${columns.join(', ')} ON ${table} WHEN ${key('OLD.')} <> ${key('NEW.')} BEGIN ${note('OLD.')} ${note('NEW.')} END;`);
    }
    // What new commitments start with is chosen for the Life, and not for the screens of one device, as the rest that is saved with it.
    // And what the computer asks of the alarms, which are the phone's (`alarmOrders.ts`).
    await db.execAsync(`CREATE TABLE IF NOT EXISTS life_settings (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alarm_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, result INTEGER);
      ${['life_settings', 'alarm_orders'].flatMap(table => ['INSERT', 'DELETE', 'UPDATE'].map(kind => `DROP TRIGGER IF EXISTS mirror_${table}_${kind.toLowerCase()};
        CREATE TRIGGER mirror_${table}_${kind.toLowerCase()} AFTER ${kind} ON ${table} BEGIN
          DELETE FROM mirror_changes WHERE tbl = '${table}' AND key = json_array(${kind === 'DELETE' ? 'OLD' : 'NEW'}.id);
          INSERT INTO mirror_changes (tbl, key) VALUES ('${table}', json_array(${kind === 'DELETE' ? 'OLD' : 'NEW'}.id)); END;`)).join('\n')}
      INSERT OR IGNORE INTO life_settings SELECT 'defaults', json_extract(body, '$.defaults') FROM display_settings WHERE json_type(body, '$.defaults') = 'object';
      UPDATE display_settings SET body = json_remove(body, '$.defaults') WHERE json_type(body, '$.defaults') IS NOT NULL;`);
    await noteTouched(db);
  },
];

export const databaseVersion = migrations.length;

/** The database already went through a newer Life, and this one does not know what it would be writing over. */
export class NewerDatabaseError extends Error {
  constructor() { super('Seus dados são de uma versão mais nova do Life. Atualize o Life para abri-los. Nada foi mudado.'); }
}

/** Brings the database to the current version, one transaction per step, so an interrupted update resumes where it stopped. */
export async function migrate(db: Database, steps = migrations) {
  const current = (await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
  if (current > steps.length) throw new NewerDatabaseError();
  for (let version = current; version < steps.length; version++) {
    try {
      await db.withTransactionAsync(async () => {
        await steps[version](db);
        await db.execAsync(`PRAGMA user_version = ${version + 1};`);
      });
    } finally { forgetColumns(db); }
  }
}
