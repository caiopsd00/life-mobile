import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DateTime, Settings } from 'luxon';
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { withoutEventAlarm } from '../core/alarms/alarmEdits';
import { freshEntry, newEventAlarm, nextAlarmFiring, type Calendar } from '../core/model';
import type { GoogleEvent } from '../core/googleCalendar/types';
import { mirrored, type MirrorTable, mirrorTables, sharedTables } from '../core/protocol/mirrorFormat';
import { migrate, migrations } from '../core/storage/migrations';
import { putRow } from '../core/storage/rows';
import { noteChanges } from '../core/storage/sides';
import { overDatabase } from '../server/database';
import { beforeSides } from './support/olderLife';

const opened = vi.hoisted(() => ({ folder: '', useFileUri: false, connections: [] as DatabaseSync[] }));

vi.mock('expo-file-system', () => ({
  File: class {
    private readonly path: string;
    constructor(directory: string, name: string) {
      this.path = join(fileURLToPath(directory), name);
    }
    get exists() { return existsSync(this.path); }
    delete() { rmSync(this.path); }
  },
}));

vi.mock('expo-sqlite', () => ({
  get defaultDatabaseDirectory() { return opened.useFileUri ? pathToFileURL(opened.folder).href : opened.folder; },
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
      async runAsync(sql: string, ...params: SQLInputValue[]) {
        const result = db.prepare(sql).run(...params);
        return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
      },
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
function setup(useFileUri = false) {
  folder = mkdtempSync(join(tmpdir(), 'life-db #%-'));
  opened.folder = folder;
  opened.useFileUri = useFileUri;
  return reopen();
}
/** The app opened again, with the phone's own way of opening the database. */
async function reopen() {
  vi.resetModules();
  const { openDatabase } = await import('../src/phone/database');
  Object.assign((await import('../core/device')).device, { openDatabase });
  return import('../core/storage');
}

afterEach(() => {
  for (const db of opened.connections.splice(0)) if (db.isOpen) db.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function snapshotForTest(storage: Awaited<ReturnType<typeof setup>>) {
  const { calendars, revision } = await storage.loadOverview();
  const entries = await storage.loadEntriesBetween('0001-01-01', '9999-12-31', revision);
  return { calendars, entries };
}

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
  expect((await snapshotForTest(storage)).entries.map(entry => entry.id)).toEqual(['saved']);
  await expect(storage.deleteCalendar(calendar.id)).rejects.toThrow(/FOREIGN KEY/);
  expect(opened.connections[0].prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(opened.connections[1].prepare('PRAGMA query_only').get()?.query_only).toBe(1);
});

it('conserva o compromisso sem agenda ao recuperar um vínculo órfão legado', async () => {
  let storage = await setup();
  await storage.saveCalendar(calendar);
  const entry = freshEntry('original', calendar.id, '2027-01-01');
  await storage.saveEntry(entry);
  const defaults = (await import('../core/settings/creationDefaults')).creationDefaults({ alarm: { snooze: 7 } });
  await storage.saveDisplaySettings({ ...(await import('../core/settings/displaySettings')).defaultDisplaySettings, defaults });
  const writer = opened.connections[0];
  writer.exec(beforeSides + 'PRAGMA foreign_keys = OFF; DELETE FROM calendars; ALTER TABLE google_sources DROP COLUMN missing_since; PRAGMA user_version = 10;');
  storage = await reopen();
  const { entries } = await snapshotForTest(storage);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'original', calendarId: null, startDay: '2027-01-01' });
  // What new commitments start with was kept along with the screens.
  expect((await storage.loadDisplaySettings())!.defaults).toEqual(defaults);
  expect(opened.connections[1].prepare('SELECT count(*) AS total FROM life_settings').get()).toEqual({ total: 1 });
  expect(opened.connections[1].prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

/** The tables with nothing the other side needs. A new table goes in `mirrorFormat.ts` or, if it is one of these, here. */
const onlyHere = ['agenda_entry_changes', 'agenda_grid_cache', 'asked', 'assistant_drafts', 'editor_drafts', 'handed', 'mirror_changes', 'mirror_line', 'other_side',
  'refused', 'sides', 'this_side', 'touched'];

it('toda coluna das tabelas que celular e servidor dividem é anotada quando muda, num banco novo e num que veio de uma versão antiga', async () => {
  const fresh = new DatabaseSync(':memory:');
  const older = new DatabaseSync(':memory:');
  for (const db of [fresh, older]) await migrate(overDatabase(db));
  older.exec(beforeSides + 'ALTER TABLE google_sources DROP COLUMN missing_since; PRAGMA user_version = 10;');
  await migrate(overDatabase(older));
  for (const db of [fresh, older]) {
    const names = (type: string) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type).map(({ name }) => String(name));
    expect(names('table')).toEqual([...mirrorTables, ...onlyHere].sort());
    const trigger = (name: string) => String(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name)?.sql);
    for (const table of mirrorTables) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => String(name));
      for (const kind of ['insert', 'delete']) expect(trigger(`mirror_${table}_${kind}`)).toContain('INSERT INTO mirror_changes');
      // One that only notes some changes has to look at every column.
      const [when] = trigger(`mirror_${table}_update`).split('BEGIN');
      expect(when).toContain('AFTER UPDATE');
      if (when.includes('WHEN')) for (const column of columns) if (!(mirrored[table] as readonly string[]).includes(column)) expect(when).toMatch(new RegExp(`OLD\\.${column}\\b`));
      if (!(sharedTables as MirrorTable[]).includes(table)) continue;
      expect(trigger(`touched_${table}_insert`)).toContain('INSERT INTO touched');
      for (const kind of ['update', 'delete']) for (const column of columns) expect(trigger(`touched_${table}_${kind}`)).toContain(`'${column}', OLD.${column}`);
    }
  }
});

it('uma coluna nova, criada por um passo do banco, chega ao outro lado e é anotada também quando só ela muda', async () => {
  const file = new DatabaseSync(':memory:');
  const db = overDatabase(file);
  await migrate(db, [...migrations, async () => { file.exec('ALTER TABLE entries ADD COLUMN extra TEXT;'); await noteChanges(db, 'entries'); }]);
  await putRow(db, 'entries', ['a'], { id: 'a', calendar_id: null, body: '{}', extra: 'antes' });
  expect(file.prepare('SELECT extra FROM entries').get()).toEqual({ extra: 'antes' });
  const last = () => file.prepare("SELECT max(seq) AS seq FROM mirror_changes WHERE tbl = 'entries' AND key = '[\"a\"]'").get()!.seq as number;
  const seen = last();
  file.exec("UPDATE this_side SET noting = 1; UPDATE entries SET extra = 'antes';");
  expect(last()).toBe(seen);
  file.exec("UPDATE entries SET extra = 'depois';");
  expect(last()).toBeGreaterThan(seen);
  expect(JSON.parse(String(file.prepare("SELECT before FROM touched WHERE tbl = 'entries'").get()!.before))).toEqual({ id: 'a', calendar_id: null, body: '{}', extra: 'antes' });
});

it('oferece, depois de o Android fechar o app, o que ficou no editor, só enquanto não foi salvo nem descartado', async () => {
  await setup();
  const reopened = async () => {
    return { storage: await reopen(), drafts: await import('../core/editor/editorDraft') };
  };
  const value = freshEntry('consulta', calendar.id, '2027-01-01');
  const draft = (title: string, existing = false) => ({ existing, type: 'entry' as const, value, changes: { initial: value, edited: { ...value, title }, placed: false,
    guestQuery: '', keepImportedRepeat: false, addMeet: false, notificationsTouched: false, switchedOff: false } });
  let { storage, drafts } = await reopened();
  await storage.saveCalendar(calendar);
  // An editor that changed nothing leaves nothing.
  await drafts.keepEditorDraft('eu');
  expect(await drafts.openEditorDraft('eu')).toEqual({});
  void drafts.keepEditorDraft('eu', draft('Con'));
  void drafts.keepEditorDraft('eu', draft('Consul'));
  await drafts.keepEditorDraft('eu', draft('Consulta'));

  ({ storage, drafts } = await reopened());
  expect(await drafts.openEditorDraft('outra')).toEqual({});
  expect(await drafts.openEditorDraft('eu')).toEqual({ draft: draft('Consulta') });
  expect(drafts.draftText(draft('Consulta'))).toBe('Você estava criando “Consulta” quando o Life fechou. Nada foi salvo ainda.');
  // The app closed right after saving: it is no longer a draft.
  await storage.saveEntry({ ...value, title: 'Consulta' });
  expect(await drafts.openEditorDraft('eu')).toEqual({ lost: false });

  await drafts.keepEditorDraft('eu', draft('Consulta médica', true));
  ({ storage, drafts } = await reopened());
  expect(await drafts.openEditorDraft('eu')).toEqual({ draft: draft('Consulta médica', true) });
  await storage.deleteEntry(value.id);
  expect(await drafts.openEditorDraft('eu')).toEqual({ lost: true });
  expect(await storage.readEditorDraft('eu')).toBeUndefined();

  // Closed between the save or the deletion and the closing of the editor.
  const close = async (change: () => Promise<unknown>) => {
    await storage.saveEntry(value);
    await drafts.keepEditorDraft('eu', draft('Retorno', true));
    const closing = drafts.leavingDraft('eu', async () => { await change(); void drafts.keepEditorDraft('eu', draft('Retorno', true)); });
    await closing.catch(() => undefined);
    ({ storage, drafts } = await reopened());
    return drafts.openEditorDraft('eu');
  };
  expect(await close(() => storage.saveEntry({ ...value, title: 'Retorno' }))).toEqual({ lost: false });
  expect(await close(() => storage.deleteEntry(value.id))).toEqual({ lost: false });
  // One that did not go through, or a change that was not the editor's, leaves the draft.
  expect(await close(async () => { throw new Error('sem espaço'); })).toEqual({ draft: draft('Retorno', true) });
  expect(await close(() => storage.saveEntry(freshEntry('outro', calendar.id, '2027-01-01')))).toEqual({ draft: draft('Retorno', true) });
  await storage.saveEntry({ ...value, location: 'Sala 2' });
  await drafts.keepEditorDraft('eu', draft('Retorno', true));
  await storage.saveEntry({ ...value, location: 'Sala 3' });
  ({ storage, drafts } = await reopened());
  expect(await drafts.openEditorDraft('eu')).toEqual({ draft: draft('Retorno', true) });

  await drafts.keepEditorDraft('eu', draft('Dentista'));
  await drafts.keepEditorDraft('eu');
  expect(await storage.readEditorDraft('eu')).toBeUndefined();
});

it.each([false, true])('copies a legacy database once (directory already a URI: %s)', async (useFileUri) => {
  let storage = await setup(useFileUri);
  const legacy = new DatabaseSync(join(opened.folder, 'vida.db'));
  legacy.exec(`CREATE TABLE calendars(id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE entries(id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
    CREATE INDEX entries_calendar_id ON entries(calendar_id);
    PRAGMA user_version = 1;`);
  const entry = freshEntry('previous-event', calendar.id, '2027-01-01');
  legacy.prepare('INSERT INTO calendars VALUES (?, ?)').run(calendar.id, JSON.stringify(calendar));
  legacy.prepare('INSERT INTO entries VALUES (?, ?, ?)').run(entry.id, calendar.id, JSON.stringify(entry));
  legacy.close();

  expect((await snapshotForTest(storage)).entries.map(item => item.id)).toEqual(['previous-event']);
  await storage.deleteEntry(entry.id);
  storage = await reopen();
  expect((await snapshotForTest(storage)).entries).toEqual([]);
  expect(existsSync(join(opened.folder, 'life.db'))).toBe(true);
});

it('opens Agenda on a fresh install with an empty SQLite file from a failed launch', async () => {
  let storage = await setup();
  const empty = new DatabaseSync(join(opened.folder, 'life.db'));
  empty.close();
  await expect(snapshotForTest(storage)).resolves.toEqual({ calendars: [], entries: [] });
  await storage.saveCalendar(calendar);

  storage = await reopen();
  expect((await snapshotForTest(storage)).calendars).toMatchObject([calendar]);
  expect(existsSync(join(opened.folder, 'vida.db'))).toBe(false);
});

it('manda todo o histórico desde o último resumo, soma o custo e separa o histórico por perfil e conta', async () => {
  const storage = await setup();
  const scope = { profile: 'owner', account: 'primary' };
  const other = { ...scope, account: 'another' };
  let latest = 0;
  for (let index = 0; index < 6; index++) {
    const { sent, pending } = await storage.startChatTurn(scope, { role: 'user', text: `Pedido ${index}`, attachments: [] });
    const usage = { prompt: 10, completion: 5, cached: 0, cacheWrite: 0, reasoning: 0, cost: index === 2 ? null : 0.001 * (index + 1) };
    const cost = index < 3 ? { cost: { model: 'm', effort: null, steps: 1, usage, total: usage.cost } } : {};
    await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: `Resposta ${index}`, ...cost });
    latest = sent.id;
  }
  await storage.startChatTurn(other, { role: 'user', text: 'Outra conta', attachments: [] });
  const first = await storage.chatContext(scope, latest);
  // No fixed window: every finished message up to the current request.
  expect(first.recent.map(message => message.text)).toEqual(['Pedido 0', 'Resposta 0', 'Pedido 1', 'Resposta 1', 'Pedido 2', 'Resposta 2',
    'Pedido 3', 'Resposta 3', 'Pedido 4', 'Resposta 4', 'Pedido 5']);
  await storage.saveChatMemory(scope, { summary: 'Primeira parte', through: first.recent[2].id });
  await storage.saveChatMemory(scope, { summary: 'Resumo antigo', through: 1 });
  const after = await storage.chatContext(scope, latest);
  expect(after.memory.summary).toBe('Primeira parte');
  expect(after.recent[0].text).toBe('Resposta 1');
  expect(after.recent).toHaveLength(8);
  expect((await storage.readChatPage(scope)).messages).toHaveLength(12);
  expect((await storage.readChatPage(other)).messages).toHaveLength(2);
  // The answer without a price counts as unknown instead of lowering the total silently.
  const spent = await storage.chatCost(scope);
  expect(spent.total).toBeCloseTo(0.003);
  expect(spent.unknown).toBe(1);
  // Interrupted before it said anything, its price is not known; still being written, it is only to come.
  expect(await storage.chatCost(other)).toEqual({ total: 0, unknown: 1 });
  expect(await storage.chatCost(other, (await storage.readChatPage(other)).messages[0].id)).toEqual({ total: 0, unknown: 0 });
  await storage.clearAssistantChat(scope);
  expect(await storage.chatCost(scope)).toEqual({ total: 0, unknown: 0 });
  expect((await storage.readChatPage(scope)).messages).toEqual([]);
  expect((await storage.readChatPage(other)).messages).toHaveLength(2);
});

it('confirma uma vez a proposta de uma conversa antiga e preserva o evento ao apagar a conversa', async () => {
  const storage = await setup();
  const scope = { profile: 'owner', account: 'primary' };
  await storage.saveCalendar(calendar);
  const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Crie um evento', attachments: [] });
  const draft = { ...freshEntry('assistant-event', null, '2027-01-01'), title: 'Evento de teste', mode: 'silent' as const, offsets: [] };
  await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: 'Proposta',
    proposal: { state: 'pending', entry: draft } });
  expect((await snapshotForTest(storage)).entries).toEqual([]);
  const confirm = (chat: typeof scope) => storage.resolveAssistantAction(chat, pending.id, { calendarId: calendar.id }, 'unused');
  await expect(confirm({ ...scope, account: 'other' })).rejects.toThrow();
  const attempts = await Promise.allSettled([confirm(scope), confirm(scope)]);
  expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect((await storage.readChatPage(scope)).messages[0]).toMatchObject({ action: { state: 'confirmed', entry: { id: draft.id } } });
  await storage.clearAssistantChat(scope);
  expect((await snapshotForTest(storage)).entries).toMatchObject([{ id: draft.id, calendarId: calendar.id, mode: 'silent' }]);
});

it('consulta somente o intervalo e conserva eventos longos e séries que começaram antes', async () => {
  const storage = await setup();
  await storage.saveCalendar(calendar);
  const base = freshEntry('base', calendar.id, '2026-01-01');
  await storage.saveEntry({ ...base, id: 'old', endDay: '2026-01-01' });
  await storage.saveEntry({ ...base, id: 'long', endDay: '2027-01-15' });
  await storage.saveEntry({ ...base, id: 'series', endDay: '2026-01-01', frequency: 'daily' });
  await storage.saveEntry({ ...base, id: 'far', startDay: '2030-01-01', endDay: '2030-01-01' });
  const { revision } = await storage.loadOverview();
  const results = await storage.loadEntriesBetween('2027-01-10', '2027-01-17', revision);
  expect(results.map(e => e.id)).toEqual(['long', 'series']);
  // As many months as a search with nothing to show reads, and the next words of the search read none of them again.
  for (let month = 0; month < 25; month++) await storage.loadEntriesBetween(`${2028 + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}-01`, '2031-01-01', revision);
  expect(await storage.loadEntriesBetween('2027-01-10', '2027-01-17', revision)).toBe(results);
  await storage.deleteEntry('long');
  const next = await storage.loadOverview();
  expect((await storage.loadEntriesBetween('2027-01-10', '2027-01-17', next.revision)).map(e => e.id)).toEqual(['series']);
});

it('separa previsão de alarmes, lembretes, cronograma, revisão e dados do editor', async () => {
  const storage = await setup();
  const inherited = { ...calendar, id: 'clock', mode: 'alarm' as const, visible: false };
  await storage.saveCalendar(calendar);
  await storage.saveCalendar(inherited);
  const base = { ...freshEntry('base', calendar.id, '2027-01-01'), startTime: '10:00', endTime: '11:00' };
  const past = { ...base, startDay: '2000-01-01', endDay: '2000-01-01' };
  await storage.saveEntry({ ...past, id: 'old-reminder', mode: 'notification' });
  await storage.saveEntry({ ...past, id: 'old-alarm', calendarId: inherited.id, mode: 'inherit' });
  await storage.saveEntry({ ...base, id: 'notification', mode: 'notification' });
  await storage.saveEntry({ ...base, id: 'master', includeInTimeline: true, icalSeries: true, icalSchedule: 'fixture' });
  await storage.saveEntry({ ...base, id: 'moved', icalParentId: 'master', guests: 'guest@example.com' });
  await storage.saveEntry({ ...base, id: 'hidden-override', icalParentId: 'master', includeInTimeline: false });

  const overview = await storage.loadOverview();
  const now = DateTime.fromISO('2027-01-01T08:00');
  // Um compromisso único que já acabou só vem enquanto o Android fala do despertador dele; avulsos e séries sempre vêm.
  expect(await storage.loadAlarmEntries(overview, false, now)).toEqual([]);
  storage.keepAlarmEntries(() => ['old-alarm', 'old-reminder']);
  expect((await storage.loadAlarmEntries(overview, false, now)).map(e => e.id)).toEqual(['old-alarm']);
  expect((await storage.loadAlarmEntries(overview, true, now)).map(e => e.id)).toEqual(['old-alarm', 'notification']);
  expect((await storage.loadTimelineCandidates('2027-01-01')).map(e => e.id)).toEqual(['master', 'moved']);
  expect((await storage.loadEntriesBetween('2027-01-01', '2027-01-01', overview.revision, true)).map(e => e.id)).toEqual(['master', 'moved']);
  await expect(storage.loadEntryContext('moved')).resolves.toMatchObject({ entry: { id: 'moved' }, parent: { id: 'master' } });
  await expect(storage.calendarUseCount(calendar.id)).resolves.toBe(5);
  await expect(storage.loadGuestSuggestions(calendar.id)).resolves.toMatchObject([{ email: 'guest@example.com' }]);
  const pages = storage.reviewEntryPages('2026-12-31');
  expect((await pages.next()).value).toMatchObject([
    { seriesId: 'notification' }, { seriesId: 'master' }, { seriesId: 'master' }, { seriesId: 'master' },
  ]);
  expect((await pages.next()).done).toBe(true);
});

it('lê os corpos do Google só para famílias ligadas ao delta e preserva vínculos antigos', async () => {
  const storage = await setup();
  const source = { id: 'remote', email: 'fixture@example.com', rank: 1, token: 'cursor' };
  await storage.saveGoogleSource(source, calendar, { entries: [], events: [
    { id: 'master', iCalUID: 'uid-a' }, { id: 'duplicate', iCalUID: 'uid-a' },
    { id: 'moved', recurringEventId: 'master' }, { id: 'other' },
    { id: 'next', iCalUID: 'uid-b' }, { id: 'next-instance', recurringEventId: 'next' },
  ] });
  expect((await storage.readGoogleEventFamilies(source.id, [{ id: 'moved', status: 'cancelled' }])).map(e => e.id))
    .toEqual(['duplicate', 'master', 'moved']);
  expect((await storage.readGoogleEventFamilies(source.id, [{ id: 'moved', recurringEventId: 'next' }])).map(e => e.id))
    .toEqual(['duplicate', 'master', 'moved', 'next', 'next-instance']);
});

it('acha no banco a família de um evento e o que espera envio sem ler a agenda inteira', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const storage = await setup();
  const source = { id: 'remote', email: 'fixture@example.com', rank: 4, token: 'cursor' };
  const series: GoogleEvent = { id: 'series', iCalUID: 'uid', summary: 'Aula', recurrence: ['RRULE:FREQ=DAILY'],
    start: { date: '2035-03-01' }, end: { date: '2035-03-02' } };
  const { calendar: agenda, entries } = projectGoogleCalendar({ id: source.id }, [series]);
  await storage.saveGoogleSource(source, agenda, { events: [series], entries: [{ ...entries[0], googlePush: { fields: { summary: 'Aula nova' } } }] });
  const asked = vi.spyOn(DatabaseSync.prototype, 'prepare');
  await storage.readGoogleEventFamilies(source.id, [{ id: 'series' }]);
  const [job] = await storage.listGooglePushJobs(source.id);
  await storage.refusedByGoogle(source.id);
  await storage.completeGooglePush(source.id, job, { ...series, summary: 'Aula nova' });
  const queries = [...new Set(asked.mock.calls.map(([sql]) => sql))].filter(sql => /^\s*(SELECT|WITH)/.test(sql));
  asked.mockRestore();
  const steps = queries.flatMap(sql => opened.connections[0].prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => String(row.detail)));
  // A search with only the agenda in the key goes through all of its events.
  expect(steps.filter(step => /SCAN (e|peer|child|old|entries|google_events)\b|google_events_1 \(source_id=\?\)/.test(step))).toEqual([]);
  expect(steps.filter(step => step.includes('entries_google_push'))).toHaveLength(3);
});

it('executa CRUD de compromisso e despertador só após confirmar, com a consulta restrita ao histórico local', async () => {
  const { DateTime } = await import('luxon');
  const { makeAction, previewEdit } = await import('../core/assistant/actions');
  const { contextText } = await import('../core/assistant/history');
  const storage = await setup();
  await storage.saveCalendar(calendar);
  const profile = { profile: 'owner', account: 'primary' };
  const tomorrow = DateTime.local().plus({ days: 1 }).toISODate()!;
  const now = DateTime.local();
  for (const kind of ['event', 'alarm'] as const) {
    const propose = async (action: ReturnType<typeof makeAction>) => {
      const { pending } = await storage.startChatTurn(profile, { role: 'user', text: 'Pedido de teste', attachments: [] });
      await storage.updateChatReply(profile, { id: pending.id, role: 'assistant', status: 'complete', text: 'Revise a proposta.',
        action: { ...action, state: 'pending' } });
      return pending.id;
    };
    const title = kind === 'event' ? 'Terapia confidencial' : 'Acordar cedo';
    const create = makeAction(kind, 'create', { title, startDay: tomorrow, startTime: '07:00' }, kind, now);
    const creationId = await propose(create);
    expect((await snapshotForTest(storage)).entries).toEqual([]);
    await expect(storage.resolveAssistantAction({ ...profile, account: 'other' }, creationId, { calendarId: calendar.id }, 'ignored')).rejects.toThrow();
    const approval = {
      calendarId: kind === 'event' ? calendar.id : undefined,
      edited: { entry: { ...create.entry!, calendarId: kind === 'event' ? calendar.id : null, startTime: '06:45', alarmTime: '06:45',
        ...(kind === 'event' ? { endTime: '07:45' } : { endTime: '06:45' }) }, keepImportedRepeat: false },
    };
    const invalidDraft = { ...approval, edited: { ...approval.edited, entry: { ...approval.edited.entry, id: 'different' } } };
    await expect(storage.resolveAssistantAction(profile, creationId, invalidDraft, 'ignored')).rejects.toThrow(/mudou/);
    expect((await snapshotForTest(storage)).entries).toEqual([]);
    const first = await Promise.allSettled([storage.resolveAssistantAction(profile, creationId, approval, 'ignored'),
      storage.resolveAssistantAction(profile, creationId, approval, 'ignored')]);
    expect(first.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    expect((await snapshotForTest(storage)).entries[0].startTime).toBe('06:45');

    const view = makeAction(kind, 'view', { targetDay: tomorrow }, 'ignored', now);
    const viewing = await propose(view);
    const pendingView = (await storage.readChatPage(profile)).messages[0];
    expect(pendingView).toMatchObject({ action: { state: 'pending' } });
    const read = await storage.resolveAssistantAction(profile, viewing, {}, 'ignored');
    expect(read).toMatchObject({ action: { state: 'confirmed', result: { entries: [{ title }] } } });
    expect(contextText(read)).not.toContain(title);

    const edit = makeAction(kind, 'edit', { targetTitle: title, title: 'Novo título' }, 'ignored', now);
    const editing = await propose(edit);
    const [target] = (await storage.loadAssistantTargets(edit)).items;
    const selection = { targetId: target.entry.id, targetRevision: target.revision,
      occurrenceDay: target.occurrenceDay, occurrenceKey: target.occurrenceKey };
    const preview = previewEdit(edit, target.entry, undefined, selection, now, calendar);
    const snapshot = JSON.stringify(preview);
    const edited = { entry: { ...preview, title: 'Título revisado no Life' }, keepImportedRepeat: false };
    await expect(storage.resolveAssistantAction(profile, editing, { ...selection, edited, editSnapshot: 'different' }, 'ignored')).rejects.toThrow(/prévia/);
    await expect(storage.resolveAssistantAction(profile, editing, { ...selection, edited, editSnapshot: snapshot }, 'ignored'))
      .resolves.toMatchObject({ action: { result: { entries: [{ title: 'Título revisado no Life' }] } } });

    const remove = makeAction(kind, 'delete', { targetTitle: 'Título revisado no Life' }, 'ignored', now);
    const discarded = await propose(remove);
    await storage.resolveAssistantAction(profile, discarded, null, 'ignored');
    expect((await snapshotForTest(storage)).entries[0].title).toBe('Título revisado no Life');

    const deleting = await propose(remove);
    const [last] = (await storage.loadAssistantTargets(remove)).items;
    await expect(storage.resolveAssistantAction(profile, deleting, selection, 'ignored')).rejects.toThrow(/mudou/);
    await storage.resolveAssistantAction(profile, deleting, { targetId: last.entry.id, targetRevision: last.revision }, 'ignored');
    expect((await snapshotForTest(storage)).entries).toEqual([]);
  }
});

it('exige escopo para excluir série, aplica só a ocorrência escolhida e bloqueia edição do Google', async () => {
  const { DateTime } = await import('luxon');
  const { makeAction, targetOccurrences } = await import('../core/assistant/actions');
  const storage = await setup();
  await storage.saveCalendar(calendar);
  const profile = { profile: 'owner', account: 'primary' };
  const now = DateTime.local();
  const start = '2035-01-01';
  const day = '2035-01-02';
  await storage.saveEntry({ ...freshEntry('series', calendar.id, start), title: 'Rotina', startTime: '10:00', endTime: '11:00',
    startDay: start, endDay: start, frequency: 'daily' });
  const remove = makeAction('event', 'delete', { targetTitle: 'Rotina', targetDay: day }, 'ignored', now);
  const { pending } = await storage.startChatTurn(profile, { role: 'user', text: 'Excluir ocorrência', attachments: [] });
  await storage.updateChatReply(profile, { id: pending.id, role: 'assistant', status: 'complete', text: 'Revise.', action: { ...remove, state: 'pending' } });
  const [target] = (await storage.loadAssistantTargets(remove)).items;
  const approval = { targetId: target.entry.id, targetRevision: target.revision,
    occurrenceDay: target.occurrenceDay, occurrenceKey: target.occurrenceKey };
  await expect(storage.resolveAssistantAction(profile, pending.id, approval, 'new')).rejects.toThrow(/série/);
  await storage.resolveAssistantAction(profile, pending.id, { ...approval, scope: 'this' }, 'new');
  const series = (await storage.loadEntryContext('series')).entry!;
  expect(targetOccurrences(series, { targetDay: day })).toEqual([]);
  expect(targetOccurrences(series, { targetDay: '2035-01-03' })).toHaveLength(1);

  await storage.saveGoogleSource({ id: 'remote-calendar', email: 'fixture@example.com', rank: 1, token: 'fixture' }, calendar, {
    entries: [{ ...freshEntry('remote', calendar.id, day), title: 'Remoto', googleSource: 'remote-calendar' }], events: [],
  });
  const remote = makeAction('event', 'delete', { targetTitle: 'Remoto' }, 'ignored', now);
  const second = await storage.startChatTurn(profile, { role: 'user', text: 'Excluir remoto', attachments: [] });
  await storage.updateChatReply(profile, { id: second.pending.id, role: 'assistant', status: 'complete', text: 'Revise.', action: { ...remote, state: 'pending' } });
  const match = (await storage.loadAssistantTargets(remote)).items[0];
  await expect(storage.resolveAssistantAction(profile, second.pending.id, { targetId: match.entry.id, targetRevision: match.revision }, 'ignored'))
    .rejects.toThrow(/Google Agenda/);
  expect((await storage.loadEntryContext(match.entry.id)).entry).toBeDefined();
});

it('leva ao Google as notificações e a cor mudadas no Life, preserva a mudança até a confirmação e volta a seguir o Google', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { googleColorPalette } = await import('../core/googleCalendar/update');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [{ method: 'popup', minutes: 30 }] };
  const source = { id: google.id, email, rank: 4, token: 'cursor', defaults: google.defaultReminders };
  const original = { id: 'meeting', iCalUID: 'meeting-uid', summary: 'Reunião', colorId: '7',
    start: { dateTime: '2035-03-01T10:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2035-03-01T11:00:00-03:00', timeZone: 'America/Sao_Paulo' },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }, { method: 'email', minutes: 60 }] } };
  const pull = async (event: GoogleEvent) => {
    const projection = projectGoogleCalendar(google, [event], [], googleColorPalette);
    await storage.saveGoogleSource(source, projection.calendar, { events: [event], entries: projection.entries });
    return (await storage.loadEntryContext(projection.entries[0].id)).entry!;
  };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const synced = await pull(original);
  await storage.setGoogleWriteDestination(google.id, email);
  expect(synced).toMatchObject({ mode: 'notification', offsets: [10] });

  // Saving new notifications keeps Google's e-mail reminder and waits to be sent.
  await expect(storage.saveEntry({ ...synced, offsets: [5, 10] })).resolves.toBe(true);
  const reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: 5 }, { method: 'popup', minutes: 10 }, { method: 'email', minutes: 60 }] };
  const [job] = await storage.listGooglePushJobs(google.id);
  expect(job).toEqual({ entryId: synced.id, eventId: 'meeting', body: { reminders }, change: expect.any(String) });
  // A sync that still brings the old event does not undo the change before Google confirms it.
  expect(await pull(original)).toMatchObject({ offsets: [5, 10], googlePush: { reminders } });
  await storage.completeGooglePush(google.id, job, { ...original, reminders });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
  expect((await pull({ ...original, reminders })).googlePush).toBeUndefined();
  // A change made later in Google comes back to the Life.
  expect(await pull({ ...original, reminders: { useDefault: true } })).toMatchObject({ offsets: [30] });

  // A Google color goes to Google; undoing before it is sent shows Google's color again.
  const current = (await storage.loadEntryContext(synced.id)).entry!;
  await expect(storage.saveEntry({ ...current, color: '#dc2127', googleColorChoice: '11' })).resolves.toBe(true);
  expect((await storage.loadEntryContext(synced.id)).entry).toMatchObject({ color: '', googleDetails: { colorId: '11', color: '#dc2127' }, googlePush: { colorId: '11' } });
  await storage.cancelGoogleCreation(synced.id);
  const restored = (await storage.loadEntryContext(synced.id)).entry!;
  expect(restored).toMatchObject({ offsets: [30], googleDetails: { colorId: '7' } });
  expect(restored.googlePush).toBeUndefined();

  // Title, time, location and description go to Google too; the entry shows Google's answer once it arrives.
  const event = (await storage.loadEntryContext(synced.id)).entry!;
  await expect(storage.saveEntry({ ...event, title: 'Reunião movida', startTime: '14:00', endTime: '15:30', location: 'Sala 2' })).resolves.toBe(true);
  const [moved] = await storage.listGooglePushJobs(google.id);
  expect(moved.body).toEqual({ summary: 'Reunião movida', location: 'Sala 2',
    start: { date: null, dateTime: '2035-03-01T14:00:00-03:00', timeZone: 'America/Sao_Paulo' },
    end: { date: null, dateTime: '2035-03-01T15:30:00-03:00', timeZone: 'America/Sao_Paulo' } });
  expect(await pull(original)).toMatchObject({ title: 'Reunião movida', startTime: '14:00', location: 'Sala 2' });
  // Google answers with its own version, which the Life shows.
  await storage.completeGooglePush(google.id, moved, { ...original, summary: 'Reunião movida', location: 'Sala 2',
    start: { dateTime: '2035-03-01T14:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2035-03-01T15:45:00-03:00', timeZone: 'America/Sao_Paulo' } });
  const confirmed = (await storage.loadEntryContext(synced.id)).entry!;
  expect(confirmed).toMatchObject({ title: 'Reunião movida', startTime: '14:00', endTime: '15:45', location: 'Sala 2' });
  expect(confirmed.googlePush).toBeUndefined();
  // Undoing a change that was not sent shows the event as Google has it.
  await storage.saveEntry({ ...confirmed, title: 'Engano', allDay: true });
  await storage.cancelGoogleCreation(synced.id);
  expect((await storage.loadEntryContext(synced.id)).entry).toMatchObject({ title: 'Reunião movida', allDay: false, startTime: '14:00' });

  // A commitment still waiting to be created goes to Google as it was last edited.
  await storage.queueGoogleCreation({ ...freshEntry('new-event', synced.calendarId, '2035-03-02'), title: 'Novo', zone: 'America/Sao_Paulo',
    startTime: '09:00', endTime: '10:00', endDay: '2035-03-02' });
  const queued = (await storage.loadEntryContext('new-event')).entry!;
  await storage.saveEntry({ ...queued, title: 'Novo nome', startTime: '11:00', endTime: '12:00' });
  expect((await storage.listGoogleCreateJobs(google.id))[0].body).toMatchObject({ summary: 'Novo nome',
    start: { dateTime: '2035-03-02T11:00:00-03:00' }, end: { dateTime: '2035-03-02T12:00:00-03:00' } });

  // A commitment kept only in the Life inside the Google agenda goes to Google when sent from the editor.
  await storage.saveEntry({ ...freshEntry('kept-local', synced.calendarId, '2035-03-03'), title: 'Só no Life', zone: 'America/Sao_Paulo' });
  await storage.queueGoogleCreation({ ...(await storage.loadEntryContext('kept-local')).entry!, title: 'Agora no Google' });
  expect((await storage.listGoogleCreateJobs(google.id)).map(job => job.body.summary)).toEqual(['Novo nome', 'Agora no Google']);
  // "Don't send", as in Google Agenda: the guests are in the Google event, without an e-mail.
  await storage.queueGoogleCreation({ ...freshEntry('quiet', synced.calendarId, '2035-03-04'), title: 'Sem e-mail', zone: 'America/Sao_Paulo',
    guests: 'guest@example.com' }, false, true, undefined, true);
  expect((await storage.listGoogleCreateJobs(google.id))[2].body).toMatchObject({ attendees: [{ email: 'guest@example.com' }], quietGuests: true });
  // A Google event is never turned into a new creation.
  await expect(storage.queueGoogleCreation(confirmed)).rejects.toThrow();

  // Without permission to send, the change stays in the Life, as the editor says.
  await storage.setGoogleWritePermission(email, false);
  const current2 = (await storage.loadEntryContext(synced.id)).entry!;
  await expect(storage.saveEntry({ ...current2, offsets: [45], googleAlertOverride: true })).resolves.toBe(false);
  expect((await storage.loadEntryContext(synced.id)).entry).toMatchObject({ offsets: [45], googleAlertOverride: true });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
});

it('muda no Google só a ocorrência, a série a partir dela ou a série inteira, como o Google Agenda pergunta', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { googleColorPalette } = await import('../core/googleCalendar/update');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const source = { id: google.id, email, rank: 4, token: 'cursor', defaults: [] };
  const zone = 'America/Sao_Paulo';
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: zone });
  const weekly: GoogleEvent = { id: 'daily', iCalUID: 'daily-uid', summary: 'Rotina', recurrence: ['RRULE:FREQ=DAILY;COUNT=10'], colorId: '10',
    start: at('2035-03-01', '10:00'), end: at('2035-03-01', '11:00'), reminders: { useDefault: true },
    attendees: [{ email: 'guest@example.com', responseStatus: 'accepted' }],
    conferenceData: { conferenceSolution: { key: { type: 'hangoutsMeet' } }, entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc' }] } };
  const pull = async (...events: GoogleEvent[]) => {
    const projection = projectGoogleCalendar(google, events, [], googleColorPalette);
    await storage.saveGoogleSource(source, projection.calendar, { events, entries: projection.entries });
    return projection.entries;
  };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const [first] = await pull(weekly);
  await storage.setGoogleWriteDestination(google.id, email);
  const series = (await storage.loadEntryContext(first.id)).entry!;

  // This event: only that occurrence changes in Google; the series stops showing it right away.
  const third = recurringOccurrence(series, '2035-03-03')!;
  // A guest added there goes with it, and Google e-mails the guests because the user chose to.
  await expect(storage.changeRecurringEvent({ series, original: series, occurrence: third, scope: 'this',
    edited: { ...occurrenceDraft(series, third), title: 'Só hoje', googleGuests: 'guest@example.com, new@example.com', googleNotify: true } })).resolves.toBe(true);
  const [single] = await storage.listGooglePushJobs(google.id);
  expect(single).toEqual({ entryId: expect.any(String), eventId: 'daily_20350303T130000Z', notify: true, change: expect.any(String),
    body: { summary: 'Só hoje', attendees: [{ email: 'guest@example.com', responseStatus: 'accepted' }, { email: 'new@example.com' }] } });
  const afterThis = (await storage.loadEntryContext(series.id)).entry!;
  expect(recurringOccurrence(afterThis, '2035-03-03')).toBeUndefined();
  const instance: GoogleEvent = { id: 'daily_20350303T130000Z', recurringEventId: 'daily', originalStartTime: at('2035-03-03', '10:00'),
    summary: 'Só hoje', start: at('2035-03-03', '10:00'), end: at('2035-03-03', '11:00'), reminders: { useDefault: true } };
  await storage.completeGooglePush(google.id, single, instance);
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
  // The next sync brings the same occurrence back under the same id, without a duplicate.
  const later: GoogleEvent = { ...instance, id: 'daily_20350307T130000Z', originalStartTime: at('2035-03-07', '10:00'),
    summary: 'Mudada no Google', start: at('2035-03-07', '10:00'), end: at('2035-03-07', '11:00') };
  const synced = await pull(weekly, instance, later);
  expect(synced.find(entry => entry.id === single.entryId)).toMatchObject({ title: 'Só hoje' });
  expect(synced).toHaveLength(3);

  // A change that exists only in the Life changes the series in the Life and leaves Google as it is.
  const kept = (await storage.loadEntryContext(series.id)).entry!;
  const fourth = recurringOccurrence(kept, '2035-03-04')!;
  await expect(storage.changeRecurringEvent({ series: kept, original: kept, occurrence: fourth, scope: 'following', newId: 'unused',
    edited: { ...occurrenceDraft(kept, fourth), includeInTimeline: true } })).resolves.toBe(false);
  await expect(storage.listGoogleCreateJobs(google.id)).resolves.toEqual([]);
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);

  // This and following: the series ends before the occurrence and a new series starts at it with the change.
  const current = (await storage.loadEntryContext(series.id)).entry!;
  expect(current.includeInTimeline).toBe(true);
  const fifth = recurringOccurrence(current, '2035-03-05')!;
  await expect(storage.changeRecurringEvent({ series: current, original: current, occurrence: fifth, scope: 'following', newId: 'rest',
    edited: { ...occurrenceDraft(current, fifth), title: 'Novo horário', startTime: '15:00', endTime: '16:00' } })).resolves.toBe(true);
  // The new part keeps the series' Google color, guests (not invited again) and video call.
  const [rest] = await storage.listGoogleCreateJobs(google.id);
  expect(rest.body).toMatchObject({ summary: 'Novo horário', colorId: '10',
    attendees: [{ email: 'guest@example.com', responseStatus: 'accepted' }], quietGuests: true,
    conferenceData: { entryPoints: [{ uri: 'https://meet.google.com/abc' }] },
    start: at('2035-03-05', '15:00'), end: at('2035-03-05', '16:00'), recurrence: ['RRULE:FREQ=DAILY;COUNT=6'] });
  // The series only ends in Google once its new part is there.
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
  const { quietGuests: _quiet, ...created } = rest.body;
  await storage.completeGoogleCreation(rest, created, projectGoogleCalendar(google, [created], [{ remoteId: created.id, entryId: 'rest', confirmed: 0 }]).entries[0], false);
  expect(await storage.listGooglePushJobs(google.id)).toEqual([{ entryId: series.id, eventId: 'daily', change: expect.any(String),
    body: { recurrence: ['RRULE:FREQ=DAILY;UNTIL=20350305T025959Z'] } }]);
  // Then the occurrence changed on its own after the cut must go too, or it stays as a copy.
  const [ending] = await storage.listGooglePushJobs(google.id);
  const endedSeries = { ...weekly, recurrence: ending.body.recurrence };
  await storage.completeGooglePush(google.id, ending, endedSeries);
  const stranded = await storage.strandedGoogleExceptions(google.id, endedSeries);
  expect(stranded).toEqual(['daily_20350307T130000Z']);
  await storage.cancelStoredGoogleOccurrences(google.id, stranded);
  await expect(storage.strandedGoogleExceptions(google.id, endedSeries)).resolves.toEqual([]);
  expect((await snapshotForTest(storage)).entries.some(entry => entry.title === 'Mudada no Google')).toBe(false);

  // This and following from the first occurrence: the series itself changes in Google, without a split.
  const ended = (await storage.loadEntryContext(series.id)).entry!;
  const opening = recurringOccurrence(ended, '2035-03-01');
  await expect(storage.changeRecurringEvent({ series: ended, original: ended, occurrence: opening, scope: 'following', newId: 'unused',
    edited: { ...occurrenceDraft(ended, opening), title: 'Rotina nova' } })).resolves.toBe(true);
  expect((await storage.listGooglePushJobs(google.id))[0]).toMatchObject({ eventId: 'daily', body: { summary: 'Rotina nova' } });
  expect(await storage.listGoogleCreateJobs(google.id)).toEqual([]);
  expect(ended.title).toBe('Rotina');
});

it('salva só o que é do Life numa ocorrência de série em que outra pessoa organiza', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { editedGoogleEntry, googleColorPalette } = await import('../core/googleCalendar/update');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const { changeEntryAlert } = await import('../core/model');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: 'America/Sao_Paulo' });
  const weekly: GoogleEvent = { id: 'weekly', iCalUID: 'weekly-uid', summary: 'Semanal', recurrence: ['RRULE:FREQ=WEEKLY'],
    start: at('2035-03-06', '10:00'), end: at('2035-03-06', '11:00'), reminders: { useDefault: true }, organizer: { email: 'organizer@example.com' } };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const projection = projectGoogleCalendar(google, [weekly], [], googleColorPalette);
  await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: [] }, projection.calendar, { events: [weekly], entries: projection.entries });
  await storage.setGoogleWriteDestination(google.id, email);
  const series = (await storage.loadEntryContext(projection.entries[0].id)).entry!;
  const calendar = (await storage.loadOverview()).calendars.find(item => item.id === series.calendarId)!;
  // The editor opens the third occurrence, whose date Google keeps from a guest, and adds an alarm.
  const third = recurringOccurrence(series, '2035-03-20')!;
  const opened = occurrenceDraft(series, third);
  const edited = editedGoogleEntry(series, changeEntryAlert(opened, calendar, 'alarm', true), opened, true);
  await expect(storage.changeRecurringEvent({ series, original: series, occurrence: third, scope: 'all', edited })).resolves.toBe(false);
  expect((await storage.loadEntryContext(series.id)).entry).toMatchObject({ mode: 'alarm', startDay: '2035-03-06' });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
});

it('aplica o padrão da agenda só aos eventos do Google que chegam depois da primeira sincronização', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { entryAlerts, eventAlarms } = await import('../core/model');
  const { creationDefaults } = await import('../core/settings/creationDefaults');
  const { defaultDisplaySettings } = await import('../core/settings/displaySettings');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [{ method: 'popup', minutes: 30 }] };
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: 'America/Sao_Paulo' });
  const single = (id: string, summary = id): GoogleEvent => ({ id, iCalUID: `${id}-uid`, summary, start: at('2035-03-06', '10:00'), end: at('2035-03-06', '10:30') });
  const weekly: GoogleEvent = { ...single('weekly'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=5'] };
  const apart: GoogleEvent = { ...single('weekly_2'), iCalUID: 'weekly-uid', recurringEventId: 'weekly',
    originalStartTime: at('2035-03-13', '10:00'), start: at('2035-03-13', '15:00'), end: at('2035-03-13', '15:30') };
  const sync = async (events: GoogleEvent[], primaryEmail: string | undefined = google.id) => {
    const projection = projectGoogleCalendar(google, events);
    await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', primaryEmail, defaults: google.defaultReminders }, projection.calendar, { events, entries: projection.entries });
    return Object.fromEntries(await Promise.all(projection.entries.map(async ({ id, googleEventId }) => [googleEventId!, (await storage.loadEntryContext(id)).entry!])));
  };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const before = await sync([single('antigo')]);
  expect(entryAlerts(before.antigo)).toEqual({ alarm: false, notification: true });
  await storage.setGoogleWriteDestination(google.id, email);

  // The general defaults first, then the agenda's own over them.
  await storage.saveDisplaySettings({ ...defaultDisplaySettings, defaults: creationDefaults({ alarm: { snooze: 7 }, event: { offsets: [10] } }) });
  const general = await sync([single('antigo'), single('geral')]);
  expect(general.geral).toMatchObject({ mode: 'notification', offsets: [10, 30], snooze: 7 });
  const agenda = (await storage.loadOverview()).calendars[0];
  await storage.saveCalendar({ ...agenda, defaults: { alarm: { rampSeconds: 90 }, event: { wake: true, alarmOffset: 45, timeline: true } } });
  const own = await sync([single('antigo'), single('geral'), single('novo'), weekly]);
  expect(own.novo).toMatchObject({ startTime: '10:00', endTime: '10:30', offsets: [10, 30], includeInTimeline: true });
  expect(eventAlarms(own.novo)).toMatchObject([{ alarmOffset: 45, snooze: 7, rampSeconds: 90 }]);
  for (const id of ['antigo', 'geral']) expect(entryAlerts(own[id]).alarm).toBe(false);

  // Later changes in Google keep the defaults, an occurrence set apart follows its series and nothing goes back to Google.
  const changed = await sync([single('antigo'), single('geral'), single('novo', 'Renomeado'), weekly, apart]);
  expect(changed.novo).toMatchObject({ title: 'Renomeado', offsets: [10, 30] });
  for (const id of ['novo', 'weekly_2']) expect(eventAlarms(changed[id])).toMatchObject([{ alarmOffset: 45, rampSeconds: 90 }]);
  expect(changed.weekly_2).toMatchObject({ startTime: '15:00', offsets: [10, 30], mode: 'alarm', notifyWithAlarm: true });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
});

it('não soma notificação nem despertador do padrão geral ao que chega na agenda de um contato', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { entryAlerts } = await import('../core/model');
  const { creationDefaults } = await import('../core/settings/creationDefaults');
  const { defaultDisplaySettings } = await import('../core/settings/displaySettings');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'contato@example.com', summary: 'Contato', accessRole: 'reader', defaultReminders: [] };
  const single = (id: string): GoogleEvent => ({ id, iCalUID: `${id}-uid`, summary: id, start: { dateTime: '2035-03-06T10:00:00-03:00', timeZone: 'America/Sao_Paulo' },
    end: { dateTime: '2035-03-06T10:30:00-03:00', timeZone: 'America/Sao_Paulo' } });
  const alertsAfterSync = async (...ids: string[]) => {
    const events = ids.map(single);
    const projection = projectGoogleCalendar(google, events);
    await storage.saveGoogleSource({ id: google.id, email, rank: 1, token: 'cursor', primaryEmail: email, defaults: [] }, projection.calendar, { events, entries: projection.entries });
    const last = projection.entries.find(entry => entry.googleEventId === ids.at(-1))!;
    return entryAlerts((await storage.loadEntryContext(last.id)).entry!);
  };
  await storage.connectGoogleAccount(email);
  await storage.saveDisplaySettings({ ...defaultDisplaySettings, defaults: creationDefaults({ event: { wake: true } }) });
  await alertsAfterSync('antigo');
  await expect(alertsAfterSync('antigo', 'novo')).resolves.toEqual({ alarm: false, notification: false });

  // Turned on in the agenda itself, they apply to what arrives from then on.
  const [contact] = (await storage.loadOverview()).calendars;
  await storage.saveCalendar({ ...contact, defaults: { event: { wake: true } } });
  await expect(alertsAfterSync('antigo', 'novo', 'depois')).resolves.toEqual({ alarm: true, notification: false });
});

it('leva o despertador da série às ocorrências que o Google guarda à parte, as de agora e as que chegarem depois', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { editedGoogleEntry } = await import('../core/googleCalendar/update');
  const { occurrenceDraft } = await import('../core/model/recurringEvents');
  const { changeEntryAlert, entryAlerts, eventAlarms } = await import('../core/model');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [{ method: 'popup', minutes: 10 }] };
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: 'America/Sao_Paulo' });
  const organizer = { email: 'organizer@example.com' };
  const daily: GoogleEvent = { id: 'daily', iCalUID: 'daily-uid', summary: 'Daily', recurrence: ['RRULE:FREQ=DAILY;COUNT=30'],
    start: at('2035-03-06', '10:00'), end: at('2035-03-06', '10:30'), reminders: { useDefault: true }, organizer };
  const apart = (day: string): GoogleEvent => ({ id: `daily_${day}`, iCalUID: 'daily-uid', recurringEventId: 'daily', summary: 'Daily',
    originalStartTime: at(day, '10:00'), start: at(day, '11:00'), end: at(day, '11:30'), reminders: { useDefault: true }, organizer });
  const sync = async (events: GoogleEvent[]) => {
    const projection = projectGoogleCalendar(google, events);
    await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: google.defaultReminders }, projection.calendar, { events, entries: projection.entries });
    return projection.entries;
  };
  const idOn = (entries: { id: string; startDay: string; icalParentId?: string }[], day: string) => entries.find(entry => entry.icalParentId && entry.startDay === day)!.id;
  const read = async (id: string) => (await storage.loadEntryContext(id)).entry!;
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const first = await sync([daily, apart('2035-03-07'), apart('2035-03-08')]);
  await storage.setGoogleWriteDestination(google.id, email);
  const opened = idOn(first, '2035-03-07'), sibling = idOn(first, '2035-03-08');

  const wakeUp = async (id: string, scope: 'this' | 'all', value: boolean) => {
    const { entry, parent } = await storage.loadEntryContext(id);
    const shown = occurrenceDraft(entry!, undefined, parent);
    const changed = { ...changeEntryAlert(shown, undefined, 'alarm', value), alarms: [newEventAlarm('primary', { alarmOffset: 45 })] };
    return storage.changeRecurringEvent({ series: parent!, original: entry!, scope, edited: editedGoogleEntry(entry!, changed, shown, true) });
  };
  // Only this one: its siblings stay without an alarm.
  await expect(wakeUp(opened, 'this', true)).resolves.toBe(false);
  expect(entryAlerts(await read(opened))).toEqual({ alarm: true, notification: true });
  expect(entryAlerts(await read(sibling)).alarm).toBe(false);
  // "All events" takes the alarm to the others too, even when the open one already had it and nothing changed in it.
  await expect(wakeUp(opened, 'all', true)).resolves.toBe(false);
  const series = (await read(opened)).icalParentId!;
  // The organizer moves one more occurrence, and Google starts to keep it apart.
  const later = idOn(await sync([daily, apart('2035-03-07'), apart('2035-03-08'), apart('2035-03-09')]), '2035-03-09');
  for (const id of [series, opened, sibling, later]) {
    const entry = await read(id);
    expect(entryAlerts(entry)).toEqual({ alarm: true, notification: true });
    expect(eventAlarms(entry).map(alarm => alarm.alarmOffset)).toEqual([45]);
  }
  expect(await read(sibling)).toMatchObject({ startDay: '2035-03-08', startTime: '11:00', offsets: [10] });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);
});

it('muda um evento do Google para outra agenda da mesma conta mantendo o que é só do Life', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const storage = await setup();
  const email = 'fixture@example.com';
  const home = { id: 'home@example.com', summary: 'Casa', accessRole: 'owner', defaultReminders: [] };
  const work = { id: 'work@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const event: GoogleEvent = { id: 'meeting', iCalUID: 'meeting-uid', summary: 'Reunião', reminders: { useDefault: true },
    start: { dateTime: '2035-03-01T10:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2035-03-01T11:00:00-03:00', timeZone: 'America/Sao_Paulo' } };
  const pull = async (google: typeof home, events: GoogleEvent[]) => {
    const projection = projectGoogleCalendar(google, events, await storage.listGoogleCreationLinks(google.id));
    await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: [] }, projection.calendar, { events, entries: projection.entries });
    return projection;
  };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const [synced] = (await pull(home, [event])).entries;
  const { calendar: workCalendar } = await pull(work, []);
  await storage.setGoogleWriteDestination(home.id, email);
  await storage.setGoogleWriteDestination(work.id, email);
  await storage.saveEntry({ ...(await storage.loadEntryContext(synced.id)).entry!, includeInTimeline: true });

  const move = await storage.planGoogleMove(synced.id, workCalendar.id);
  expect(move).toEqual({ entryId: synced.id, sourceId: home.id, eventId: 'meeting', destination: work.id, email });
  await storage.finishGoogleMove(move);
  // The old agenda no longer has it, and the new one brings it back under the same entry, with the Life's settings.
  await pull(home, []);
  const [moved] = (await pull(work, [event])).entries;
  expect(moved.id).toBe(synced.id);
  expect((await storage.loadEntryContext(synced.id)).entry).toMatchObject({ calendarId: workCalendar.id, googleSource: work.id, includeInTimeline: true });
  expect((await snapshotForTest(storage)).entries.filter(entry => entry.title === 'Reunião')).toHaveLength(1);
});

it('muda e exclui no Google "este evento até" o dia escolhido, uma ocorrência por vez, sem dividir a série', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { googleColorPalette } = await import('../core/googleCalendar/update');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: 'America/Sao_Paulo' });
  const daily: GoogleEvent = { id: 'daily', iCalUID: 'daily-uid', summary: 'Rotina', recurrence: ['RRULE:FREQ=DAILY;COUNT=10'],
    start: at('2035-03-01', '10:00'), end: at('2035-03-01', '11:00'), reminders: { useDefault: true } };
  const projection = projectGoogleCalendar(google, [daily], [], googleColorPalette);
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: [] }, projection.calendar, { events: [daily], entries: projection.entries });
  await storage.setGoogleWriteDestination(google.id, email);
  const series = async () => (await storage.loadEntryContext(projection.entries[0].id)).entry!;
  // An occurrence already kept apart is reached too.
  const before = await series();
  const fourth = recurringOccurrence(before, '2035-03-04')!;
  await storage.changeRecurringEvent({ series: before, original: before, occurrence: fourth, scope: 'this', edited: { ...occurrenceDraft(before, fourth), title: 'À parte' } });

  const current = await series();
  const third = recurringOccurrence(current, '2035-03-03')!;
  await expect(storage.changeRecurringEvent({ series: current, original: current, occurrence: third, scope: 'until', untilDay: '2035-03-05', newId: 'unused',
    edited: { ...occurrenceDraft(current, third), title: 'Viagem', startTime: '11:00', endTime: '12:00' } })).resolves.toBe(true);
  const jobs = await storage.listGooglePushJobs(google.id);
  expect(jobs.map(job => [job.eventId, job.body.summary, job.body.start?.dateTime]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
    ['daily_20350303T130000Z', 'Viagem', '2035-03-03T11:00:00-03:00'],
    ['daily_20350304T130000Z', 'Viagem', '2035-03-04T11:00:00-03:00'],
    ['daily_20350305T130000Z', 'Viagem', '2035-03-05T11:00:00-03:00'],
  ]);
  const after = await series();
  expect(['2035-03-02', '2035-03-03', '2035-03-05', '2035-03-06'].map(day => !!recurringOccurrence(after, day))).toEqual([true, false, false, true]);
  expect(after.googleEventId).toBe('daily');

  // Deleting: one Google deletion per occurrence, the exceptions by their own id.
  const sixth = recurringOccurrence(after, '2035-03-06')!;
  const plans = await storage.planGoogleRangeDeletion({ series: after, original: after, occurrence: recurringOccurrence(after, '2035-03-02'), scope: 'until', untilDay: '2035-03-06' });
  expect(plans.map(plan => [plan.scope, plan.eventId])).toEqual([['this', 'daily_20350302T130000Z'], ['event', 'daily_20350303T130000Z'],
    ['event', 'daily_20350304T130000Z'], ['event', 'daily_20350305T130000Z'], ['this', 'daily_20350306T130000Z']]);
  expect(sixth).toBeDefined();
  await expect(storage.planGoogleRangeDeletion({ series: after, original: after, occurrence: recurringOccurrence(after, '2035-03-02'), scope: 'until',
    untilDay: '2035-03-01' })).rejects.toThrow(/igual ou depois/);
});

it('exclui no Google o evento, só a ocorrência, a série a partir dela ou a série inteira', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const { googleColorPalette } = await import('../core/googleCalendar/update');
  const { recurringOccurrence } = await import('../core/model/recurringEvents');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00-03:00`, timeZone: 'America/Sao_Paulo' });
  const daily: GoogleEvent = { id: 'daily', iCalUID: 'daily-uid', summary: 'Rotina', recurrence: ['RRULE:FREQ=DAILY;COUNT=10'],
    start: at('2035-03-01', '10:00'), end: at('2035-03-01', '11:00') };
  const single: GoogleEvent = { id: 'once', iCalUID: 'once-uid', summary: 'Única', start: at('2035-03-02', '15:00'), end: at('2035-03-02', '16:00') };
  const projection = projectGoogleCalendar(google, [daily, single], [], googleColorPalette);
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: [] }, projection.calendar,
    { events: [daily, single], entries: projection.entries });
  await storage.setGoogleWriteDestination(google.id, email);
  const id = (title: string) => projection.entries.find(entry => entry.title === title)!.id;
  const series = async () => (await storage.loadEntryContext(id('Rotina'))).entry!;

  // A single event.
  const once = await storage.planGoogleDeletion(id('Única'));
  expect(once).toMatchObject({ scope: 'event', eventId: 'once' });
  await storage.finishGoogleDeletion(once);
  expect((await storage.loadEntryContext(id('Única'))).entry).toBeUndefined();

  // This event: the occurrence is gone and stays gone.
  const current = await series();
  const third = await storage.planGoogleDeletion(current.id, { series: current, original: current, occurrence: recurringOccurrence(current, '2035-03-03'), scope: 'this' });
  expect(third).toMatchObject({ scope: 'this', eventId: 'daily_20350303T130000Z' });
  await storage.finishGoogleDeletion(third);
  expect(recurringOccurrence(await series(), '2035-03-03')).toBeUndefined();
  expect(recurringOccurrence(await series(), '2035-03-04')).toBeDefined();

  // This and following: the series ends before the occurrence.
  const before = await series();
  const following = await storage.planGoogleDeletion(before.id, { series: before, original: before, occurrence: recurringOccurrence(before, '2035-03-05'), scope: 'following' });
  expect(following).toMatchObject({ scope: 'following', eventId: 'daily', recurrence: ['RRULE:FREQ=DAILY;UNTIL=20350305T025959Z'] });
  await storage.finishGoogleDeletion(following, { ...daily, recurrence: following.recurrence });
  expect(recurringOccurrence(await series(), '2035-03-04')).toBeDefined();
  expect(recurringOccurrence(await series(), '2035-03-06')).toBeUndefined();

  // From the first occurrence, the whole series goes.
  const rest = await series();
  const all = await storage.planGoogleDeletion(rest.id, { series: rest, original: rest, occurrence: recurringOccurrence(rest, '2035-03-01'), scope: 'following' });
  expect(all).toMatchObject({ scope: 'all', eventId: 'daily' });
  await storage.setGoogleWritePermission(email, false);
  await expect(storage.planGoogleDeletion(rest.id)).rejects.toThrow(/Google Agenda/);
  await storage.finishGoogleDeletion(all);
  expect((await storage.loadEntryContext(rest.id)).entry).toBeUndefined();
});

it('guarda um filtro para cada tela e leva para todas o que antes era ocultado de uma vez', async () => {
  const { defaultDisplaySettings, screenCalendars } = await import('../core/settings/displaySettings');
  const storage = await setup();
  const work = { ...calendar, id: 'work', name: 'Trabalho' };
  await storage.saveCalendar(calendar);
  await storage.saveCalendar({ ...work, visible: false });
  const { screens: _screens, ...legacy } = defaultDisplaySettings;
  const shared = { alarm: true, inPerson: false, unassigned: false };
  opened.connections.at(-1)!.prepare('INSERT INTO display_settings VALUES (1, ?)').run(JSON.stringify({ ...legacy, selection: shared, standalone: false }));

  // The agenda hidden before, and the shared choices, start the same on every screen.
  const migrated = (await storage.loadDisplaySettings())!;
  const before = { hiddenCalendars: ['work'], selection: shared, standalone: false };
  expect(migrated.screens).toEqual({ agenda: before, timeline: before, alarms: before });
  expect(migrated).not.toHaveProperty('selection');

  // Showing the agenda only in Despertador leaves Agenda and Cronograma as they were.
  const alarms = { hiddenCalendars: [], selection: shared, standalone: true };
  await storage.saveDisplaySettings({ ...migrated, screens: { ...migrated.screens, alarms } });
  const saved = (await storage.loadDisplaySettings())!;
  expect(saved.screens).toEqual({ agenda: before, timeline: before, alarms });
  const { calendars } = await storage.loadOverview();
  expect(calendars.every(item => item.visible)).toBe(true);
  expect(screenCalendars('agenda', calendars, saved.screens.agenda).map(item => [item.id, item.visible])).toEqual([['local', true], ['work', false]]);
  expect(screenCalendars('alarms', calendars, saved.screens.alarms).every(item => item.visible)).toBe(true);
});

it('persists only current agenda blocks and caps the offline cache', async () => {
  const storage = await setup();
  const before = (await storage.loadOverview()).revision;
  await storage.saveAgendaGridBlock('front', before, '{"slots":[]}');
  expect(await storage.readAgendaGridBlock('front', before)).toBe('{"slots":[]}');

  await storage.saveEntry(freshEntry('local-edit', null, '2026-12-10'));
  const after = (await storage.loadOverview()).revision;
  expect(after).toBeGreaterThan(before);
  expect(await storage.readAgendaGridBlock('front', after)).toBeUndefined();
  await storage.saveAgendaGridBlock('front', after, 'current');
  await storage.saveAgendaGridBlock('front', before, 'late old request');
  expect(await storage.readAgendaGridBlock('front', after)).toBe('current');

  for (let day = 0; day < 10; day++) await storage.saveAgendaGridBlock('day-' + day, after, 'cached');
  expect(await storage.readAgendaGridBlock('front', after)).toBeUndefined();
  expect(await storage.readAgendaGridBlock('day-9', after)).toBe('cached');
});


it('opens a new agenda cache from SQLite with the complete recurring events', async () => {
  const storage = await setup();
  const { agendaGridCache } = await import('../src/agenda/agendaQueries');
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => { callback(); return 1; });
  const selected = DateTime.fromISO('2026-12-10');
  const selection = { alarm: false, inPerson: false, unassigned: true };
  const entry = { ...freshEntry('recurring', null, '2026-12-01'), title: 'Compromisso recorrente', frequency: 'daily' as const };
  try {
    await storage.saveEntry(entry);
    const { calendars, revision } = await storage.loadOverview();
    const first = agendaGridCache(calendars, selection, '', '#fff', 'local');
    await first.read(selected, revision);
    await storage.saveAgendaGridBlock('test-fence', revision, '');
    const source = vi.spyOn(storage, 'loadEntriesBetween');
    const reopened = agendaGridCache(calendars, selection, '', '#fff', 'local');
    await reopened.read(selected, revision);
    expect(reopened.peek(selected)).toEqual(first.peek(selected));
    expect(reopened.peek(selected)?.map(item => item.entry.title)).toEqual([entry.title]);
    expect(source).not.toHaveBeenCalled();
    const otherProfile = agendaGridCache(calendars, selection, '', '#fff', 'other');
    await otherProfile.read(selected, revision);
    expect(source).toHaveBeenCalledOnce();
    source.mockRestore();
    await storage.saveAgendaGridBlock('test-fence', revision, '');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('deletes and restores a standalone alarm with its saved group', async () => {
  const storage = await setup();
  const alarm = { ...freshEntry('standalone', null, '2027-01-01', 'alarm'), alarmGroup: 'Manhã', enabled: true };
  await storage.saveEntry(alarm);
  const removed = await storage.changeEntries([alarm.id], () => undefined);
  expect((await storage.loadEntryContext(alarm.id)).entry).toBeUndefined();
  await storage.undoEntries(removed);
  expect((await storage.loadEntryContext(alarm.id)).entry).toEqual(alarm);
  await expect(storage.undoEntries(removed)).rejects.toThrow('já existe');
});

it('deletes just the linked alarm, preserves notifications and restores without replacing event edits', async () => {
  const storage = await setup();
  const first = newEventAlarm('first', { alarmGroup: 'Trabalho' });
  const second = newEventAlarm('second');
  const event = { ...freshEntry('event', null, '2027-01-01'), mode: 'alarm' as const, notifyWithAlarm: true, alarms: [first, second] };
  await storage.saveEntry(event);
  const remove = (id: string, alarmId: string) => storage.changeEntries([id], entry => ({ ...entry, ...withoutEventAlarm(entry, alarmId) }));
  const removedFirst = await remove(event.id, first.id);
  expect((await storage.loadEntryContext(event.id)).entry).toMatchObject({ mode: 'alarm', alarms: [second] });
  const removedLast = await remove(event.id, second.id);
  const remaining = (await storage.loadEntryContext(event.id)).entry!;
  expect(remaining).toMatchObject({ mode: 'notification', offsets: event.offsets, alarms: [] });
  await storage.saveEntry({ ...remaining, title: 'Edited while the alarm was absent' });
  await storage.undoEntries(removedLast);
  await storage.undoEntries(removedFirst);
  expect((await storage.loadEntryContext(event.id)).entry).toMatchObject({
    title: 'Edited while the alarm was absent', mode: 'alarm', notifyWithAlarm: true, alarms: [first, second],
  });
});

it('desfaz a mudança dos despertadores da série toda em cada registro, sem levar o que mudou depois', async () => {
  const storage = await setup();
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const alarms = [newEventAlarm('sair')];
  const series = { ...freshEntry('aula', null, '2035-03-01'), title: 'Aula', frequency: 'daily' as const, mode: 'alarm' as const, alarms };
  await storage.saveEntry(series);
  await storage.saveEntry({ ...freshEntry('apart', null, '2035-03-02'), title: 'Aula', mode: 'alarm', icalParentId: 'aula', recurrenceId: '2035-03-02',
    alarms: [{ ...alarms[0], alarmOffset: 60, alarmSkipDay: '2035-03-02' }] });
  const before = await storage.loadSeries('aula');
  expect(before.map(entry => entry.id)).toEqual(['aula', 'apart']);
  const occurrence = recurringOccurrence(before[0], '2035-03-04')!;
  await storage.changeRecurringEvent({ series: before[0], original: before[0], occurrence, scope: 'all',
    edited: { ...occurrenceDraft(before[0], occurrence), alarms: [{ ...alarms[0], snooze: 3 }] } });
  const after = await storage.loadSeries('aula');
  expect(after.map(entry => entry.alarms![0].snooze)).toEqual([3, 3]);
  await storage.saveEntry({ ...after[1], location: 'Sala 2' });
  await storage.undoEntries(before.map((entry, index) => ({ before: entry, after: after[index] })));
  expect(await storage.loadSeries('aula')).toEqual([before[0], { ...before[1], location: 'Sala 2' }]);
});

it('muda e exclui um despertador no registro como ele está agora, sem levar ao Google o que a tela ainda mostrava', async () => {
  const { projectGoogleCalendar } = await import('../core/googleCalendar/projection');
  const storage = await setup();
  const email = 'fixture@example.com';
  const google = { id: 'writable@example.com', summary: 'Trabalho', accessRole: 'owner', defaultReminders: [] };
  const pull = async (summary: string, hour: number) => {
    const event: GoogleEvent = { id: 'meeting', iCalUID: 'meeting-uid', summary, start: { dateTime: `2035-03-01T${hour}:00:00-03:00`, timeZone: 'America/Sao_Paulo' },
      end: { dateTime: `2035-03-01T${hour + 1}:00:00-03:00`, timeZone: 'America/Sao_Paulo' }, reminders: { useDefault: false } };
    const projection = projectGoogleCalendar(google, [event]);
    await storage.saveGoogleSource({ id: google.id, email, rank: 4, token: 'cursor', defaults: [] }, projection.calendar, { events: [event], entries: projection.entries });
    return (await storage.loadEntryContext(projection.entries[0].id)).entry!;
  };
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  const synced = await pull('Reunião', 10);
  await storage.setGoogleWriteDestination(google.id, email);
  const alarms = [newEventAlarm('first'), newEventAlarm('second')];
  await storage.saveEntry({ ...synced, mode: 'alarm', alarms });
  const shown = await pull('Reunião movida', 14);
  const [{ before }] = await storage.changeEntries([synced.id], entry => ({ ...entry, alarms: [{ ...entry.alarms![0], alarmEnabled: false }, entry.alarms![1]] }));
  expect(before).toEqual(shown);
  expect((await storage.loadEntryContext(synced.id)).entry).toMatchObject({ title: 'Reunião movida', startTime: '14:00', alarms: [{ alarmEnabled: false }, alarms[1]] });
  await expect(storage.listGooglePushJobs(google.id)).resolves.toEqual([]);

  // Um que ainda está indo para o Google também perde um despertador, e o recebe de volta.
  await storage.queueGoogleCreation({ ...freshEntry('novo', synced.calendarId, '2035-03-02'), title: 'Novo', mode: 'alarm', alarms });
  const removed = await storage.changeEntries(['novo'], entry => ({ ...entry, ...withoutEventAlarm(entry, 'first') }));
  expect((await storage.loadEntryContext('novo')).entry!.alarms).toEqual([alarms[1]]);
  await storage.undoEntries(removed);
  expect((await storage.loadEntryContext('novo')).entry!.alarms).toEqual(alarms);

  // O que já saiu da agenda não volta a existir.
  await expect(storage.changeEntries(['excluído'], entry => entry)).resolves.toEqual([]);
  expect((await storage.loadEntryContext('excluído')).entry).toBeUndefined();
});

it('lists saved group names from standalone and linked alarms without applying view or active filters', async () => {
  const storage = await setup();
  const local = { ...freshEntry('local', null, '2027-01-01', 'alarm'), enabled: false, alarmGroup: '  Rotina  da manhã ' };
  await storage.saveEntry(local);
  await storage.saveEntry({ ...local, id: 'duplicate', alarmGroup: 'rotina da manhã' });
  await storage.saveEntry({ ...freshEntry('event', null, '2027-01-01'), alarms: [
    newEventAlarm('first', { alarmGroup: 'Trabalho' }),
    newEventAlarm('empty', { alarmGroup: ' ' }),
  ] });
  const names = await storage.loadAlarmGroupNames();
  expect(names.map(name => name.toLocaleLowerCase('pt-BR'))).toEqual(['rotina da manhã', 'trabalho']);
});

it('gives a whole picture of the database and leaves nothing behind', async () => {
  const storage = await setup();
  const { withDatabaseSnapshot } = await import('../src/lifeServer/snapshot');
  await storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
  let path = '';
  await withDatabaseSnapshot(async (file, counts) => {
    path = (file as unknown as { path: string }).path;
    expect(counts).toMatchObject({ calendars: 1, entries: 0 });
    const copy = new DatabaseSync(path, { readOnly: true });
    expect(copy.prepare('SELECT id FROM calendars').all()).toEqual([{ id: 'casa' }]);
    copy.close();
  });
  expect(existsSync(path)).toBe(false);
  await expect(withDatabaseSnapshot(async () => { throw new Error('sem rede'); })).rejects.toThrow('sem rede');
  expect(existsSync(path)).toBe(false);
  expect((await storage.loadOverview()).calendars).toHaveLength(1);
});

it('em viagem, o despertador avulso toca na hora de onde o celular está, sem mudar o banco, e o compromisso segue no fuso dele', async () => {
  const home = Settings.defaultZone;
  try {
    Settings.defaultZone = 'America/Sao_Paulo';
    const storage = await setup();
    const zone = 'America/Sao_Paulo';
    await storage.saveEntry({ ...freshEntry('acordar', null, '2027-01-08', 'alarm'), zone, startTime: '07:00' });
    await storage.saveEntry({ ...freshEntry('reuniao', null, '2027-01-08'), zone, startTime: '10:00', endTime: '11:00', mode: 'alarm' });
    const now = DateTime.fromISO('2027-01-07T12:00', { zone });
    const rings = async () => {
      const overview = await storage.loadOverview();
      return (await storage.loadAlarmEntries(overview, true, now)).map(entry => [entry.id, DateTime.fromMillis(nextAlarmFiring(entry, now)!.at).toUTC().toFormat('dd HH:mm')]);
    };
    expect(await rings()).toEqual([['acordar', '08 10:00'], ['reuniao', '08 13:00']]);
    Settings.defaultZone = 'Europe/Lisbon';
    expect(await rings()).toEqual([['acordar', '08 07:00'], ['reuniao', '08 13:00']]);
  } finally { Settings.defaultZone = home; }
});

it('guarda a revisão deixada no meio de cada tela, até ela acabar, também com o app fechado', async () => {
  let storage = await setup();
  const progress = { fields: ['title' as const], seen: ['a:', 'b:'], origins: { c: 'b' } };
  await storage.saveReviewProgress('agenda', { ...progress, seen: ['a:'] });
  await storage.saveReviewProgress('agenda', progress);
  await storage.saveReviewProgress('alarms', progress);
  storage = await reopen();
  expect(await storage.loadReviewProgress('agenda')).toEqual(progress);
  await storage.saveReviewProgress('agenda');
  expect(await Promise.all((['agenda', 'timeline', 'alarms'] as const).map(storage.loadReviewProgress))).toEqual([undefined, undefined, progress]);
});
