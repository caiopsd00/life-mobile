import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DateTime } from 'luxon';
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { freshEntry, newEventAlarm, type Calendar } from '../src/model';

const opened = vi.hoisted(() => ({ folder: '', useFileUri: false, connections: [] as DatabaseSync[] }));

vi.mock('expo-file-system', () => ({
  File: class {
    private readonly path: string;
    constructor(directory: string, name: string) {
      this.path = join(fileURLToPath(directory), name);
    }
    get exists() { return existsSync(this.path); }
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
  vi.resetModules();
  folder = mkdtempSync(join(tmpdir(), 'life-db #%-'));
  opened.folder = folder;
  opened.useFileUri = useFileUri;
  return import('../src/storage');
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
  const writer = opened.connections[0];
  writer.exec('PRAGMA foreign_keys = OFF; DELETE FROM calendars; PRAGMA user_version = 10;');
  vi.resetModules();
  storage = await import('../src/storage');
  const { entries } = await snapshotForTest(storage);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'original', calendarId: null, startDay: '2027-01-01' });
  expect(opened.connections[1].prepare('PRAGMA foreign_key_check').all()).toEqual([]);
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
  vi.resetModules();
  storage = await import('../src/storage');
  expect((await snapshotForTest(storage)).entries).toEqual([]);
  expect(existsSync(join(opened.folder, 'life.db'))).toBe(true);
});

it('opens Agenda on a fresh install with an empty SQLite file from a failed launch', async () => {
  let storage = await setup();
  const empty = new DatabaseSync(join(opened.folder, 'life.db'));
  empty.close();
  await expect(snapshotForTest(storage)).resolves.toEqual({ calendars: [], entries: [] });
  await storage.saveCalendar(calendar);

  vi.resetModules();
  storage = await import('../src/storage');
  expect((await snapshotForTest(storage)).calendars).toMatchObject([calendar]);
  expect(existsSync(join(opened.folder, 'vida.db'))).toBe(false);
});

it('manda todo o histórico desde o último resumo e separa o histórico por perfil e conta', async () => {
  const storage = await setup();
  const scope = { profile: 'owner', account: 'primary' };
  const other = { ...scope, account: 'another' };
  let latest = 0;
  for (let index = 0; index < 6; index++) {
    const { sent, pending } = await storage.startChatTurn(scope, { role: 'user', text: `Pedido ${index}`, attachments: [] });
    await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: `Resposta ${index}` });
    latest = sent.id;
  }
  await storage.startChatTurn(other, { role: 'user', text: 'Outra conta do ChatGPT', attachments: [] });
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
  await storage.clearAssistantChat(scope);
  expect((await storage.readChatPage(scope)).messages).toEqual([]);
  expect((await storage.readChatPage(other)).messages).toHaveLength(2);
});

it('confirma uma proposta uma vez e preserva o evento ao apagar a conversa', async () => {
  const storage = await setup();
  const scope = { profile: 'owner', account: 'primary' };
  await storage.saveCalendar(calendar);
  const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Crie um evento', attachments: [] });
  const draft = { ...freshEntry('assistant-event', null, '2027-01-01'), title: 'Evento de teste', mode: 'silent' as const, offsets: [] };
  await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: 'Proposta',
    proposal: { state: 'pending', entry: draft } });
  expect((await snapshotForTest(storage)).entries).toEqual([]);
  await expect(storage.resolveChatProposal({ ...scope, account: 'other' }, pending.id, calendar.id)).rejects.toThrow();
  const attempts = await Promise.allSettled([storage.resolveChatProposal(scope, pending.id, calendar.id),
    storage.resolveChatProposal(scope, pending.id, calendar.id)]);
  expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect((await storage.readChatPage(scope)).messages[0]).toMatchObject({ proposal: { state: 'saved' } });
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
  expect((await storage.loadAlarmEntries(overview)).map(e => e.id)).toEqual(['old-alarm']);
  expect((await storage.loadAlarmEntries(overview, '2026-12-30')).map(e => e.id)).toEqual(['old-alarm', 'notification']);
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

it('executa CRUD de compromisso e despertador só após confirmar, com a consulta restrita ao histórico local', async () => {
  const { DateTime } = await import('luxon');
  const { makeAction, previewEdit } = await import('../src/chatgpt/actions');
  const { contextText } = await import('../src/chatgpt/history');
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
  const { makeAction, targetOccurrences } = await import('../src/chatgpt/actions');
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
  const { agendaGridCache } = await import('../src/agendaQueries');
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
  const removed = await storage.removeAlarmCard(alarm.id, 'primary');
  expect((await storage.loadEntryContext(alarm.id)).entry).toBeUndefined();
  await storage.restoreAlarmCard(removed);
  expect((await storage.loadEntryContext(alarm.id)).entry).toMatchObject(alarm);
});

it('deletes just the linked alarm, preserves notifications and restores without replacing event edits', async () => {
  const storage = await setup();
  const first = newEventAlarm('first', { alarmGroup: 'Trabalho' });
  const second = newEventAlarm('second');
  const event = { ...freshEntry('event', null, '2027-01-01'), mode: 'alarm' as const, notifyWithAlarm: true, alarms: [first, second] };
  await storage.saveEntry(event);
  const removedFirst = await storage.removeAlarmCard(event.id, first.id);
  expect((await storage.loadEntryContext(event.id)).entry).toMatchObject({ mode: 'alarm', alarms: [second] });
  const removedLast = await storage.removeAlarmCard(event.id, second.id);
  const remaining = (await storage.loadEntryContext(event.id)).entry!;
  expect(remaining).toMatchObject({ mode: 'notification', offsets: event.offsets, alarms: [] });
  await storage.saveEntry({ ...remaining, title: 'Edited while the alarm was absent' });
  await storage.restoreAlarmCard(removedLast);
  await storage.restoreAlarmCard(removedFirst);
  expect((await storage.loadEntryContext(event.id)).entry).toMatchObject({
    title: 'Edited while the alarm was absent', mode: 'alarm', notifyWithAlarm: true, alarms: [first, second],
  });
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
