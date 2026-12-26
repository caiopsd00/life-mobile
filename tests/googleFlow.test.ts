import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { sendingLabel } from '../src/agenda/agendaView';
import type { AlarmNotice } from '../core/alarms/alarmActions';
import type { Calendar, Entry } from '../core/model';
import type { RecurringAction, RecurringScope } from '../core/model/recurringEvents';
import { at, FakeGoogle, zone } from './support/fakeGoogle';

/** From what is done on a screen of the Life to what Google Agenda shows, and back, with the real storage and sync. */

const me = 'eu@exemplo.com';
/** Android's alarms, only where a case speaks of them, and the Google tokens it keeps: the same one until it is told to forget it. */
const phone = vi.hoisted(() => ({ alarms: null as object | null, tokens: 1 }));
vi.mock('expo', () => {
  const ask = async (email: string) => ({ email, accessToken: `teste:${email}:${phone.tokens}` });
  return { requireOptionalNativeModule: (name: string) => name === 'LifeGoogleCalendar'
    ? { connect: async () => null, authorize: ask, authorizeProfile: ask, authorizeCreate: ask, authorizePeople: ask,
      forgetToken: async (token: string) => { if (token.endsWith(`:${phone.tokens}`)) phone.tokens++; } } : name === 'LifeAlarms' ? phone.alarms : null };
});
vi.mock('expo-crypto', () => import('node:crypto'));
vi.mock('expo-sqlite', () => import('../server/phone/sqlite'));
vi.mock('expo-file-system', () => import('../server/phone/files'));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));

// Each case opens the app again on a database of its own.
const folders: string[] = [];
afterEach(() => { phone.alarms = null; phone.tokens = 1; vi.useRealTimers(); vi.unstubAllGlobals(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

async function life(google: FakeGoogle, accounts = [me]) {
  vi.resetModules();
  vi.stubGlobal('fetch', google.fetch);
  const folder = mkdtempSync(join(tmpdir(), 'life-google-'));
  folders.push(folder);
  (await import('expo-sqlite') as unknown as typeof import('../server/phone/sqlite')).useDatabaseFolder(folder);
  const storage = await import('../core/storage');
  const sync = await import('../core/googleCalendar/sync');
  const model = await import('../core/model');
  const recurring = await import('../core/model/recurringEvents');
  const { recordActions } = await import('../core/records/recordActions');
  for (const email of accounts) { await storage.connectGoogleAccount(email); await storage.setGoogleWritePermission(email, true); }
  await sync.syncGoogleCalendars();
  const { calendars } = await storage.loadOverview();
  const sending: Promise<unknown>[] = [];
  const screen = recordActions({ write: async job => { await job(); }, refresh() {}, reload: async () => undefined, calendars,
    sendOutbox: () => sending.push(sync.sendQueuedGoogleCreation()), syncNow: () => sending.push(sync.syncGoogleCalendars()), seriesContinued() {} });
  const entries = async () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision);
  const occurrencesOf = async (from: string, to: string) => (await entries()).flatMap(entry =>
    model.occurrences(entry, DateTime.fromISO(from, { zone }), DateTime.fromISO(to, { zone }))).sort((a, b) => +a.start - +b.start);
  const quiet = async () => undefined;
  const { recordEdits } = await import('../core/records/recordEdits');
  const { alarmActions } = await import('../core/alarms/alarmActions');
  const write = async (job: () => Promise<unknown>) => { await job(); };
  const said: AlarmNotice[] = [];
  const notify = (notice?: AlarmNotice) => { said.at(-1)?.leave?.(); if (notice) said.push(notice); };
  const edits = recordEdits({ write, records: screen, notify, alarmActions: alarmActions({ write, calendars, notify, queueChanged() {} }), leaving: change => change() });
  return {
    storage, sync, model, entries, calendars, edits,
    /** The last notice on screen. */
    said: () => said.at(-1)!,
    screen: { ...screen,
      /** A change to a series whose "Desfazer" was let go. */
      async changeSeries(action: RecurringAction) { (await screen.editSeries(action, quiet))?.leave(); },
      async publishSeries(action: RecurringAction, sending: Parameters<typeof screen.publishSeries>[1]) { (await screen.publishSeries(action, sending, quiet))?.leave(); } },
    find: async (title: string) => (await entries()).find(entry => entry.title === title)!,
    /** What the screens send in the background. */
    async settled() { while (sending.length) await sending.shift(); },
    shows: async (from: string, to: string) => (await occurrencesOf(from, to)).map(item => `${item.start.setZone(zone).toFormat('yyyy-MM-dd HH:mm')} ${item.entry.title}`),
    async alarms(from: string) {
      const agendas = (await storage.loadOverview()).calendars;
      return (await entries()).flatMap(entry => model.planEntryAlerts(entry, agendas.find(item => item.id === entry.calendarId), DateTime.fromISO(from, { zone })).jobs)
        .filter(job => job.mode === 'alarm').map(job => DateTime.fromMillis(job.at, { zone }).toFormat('yyyy-MM-dd HH:mm')).sort();
    },
    /** Drags the occurrence of a day by some days. */
    async drag(entry: Entry, day: string, days: number, scope: RecurringScope) {
      const occurrence = recurring.recurringOccurrence(entry, day)!;
      await screen.moveTime({ entry, day, statusKey: model.occurrenceStatusKey(occurrence) }, days * 86_400_000, scope, undefined, true);
    },
    /** Changes a series from the occurrence of a day, as its editor does; without an edit, deletes that part of it. */
    async change(entry: Entry, day: string, scope: RecurringScope, edit?: Partial<Entry>) {
      const occurrence = recurring.recurringOccurrence(entry, day);
      await this.screen.changeSeries({ series: entry, original: entry, occurrence, scope, keepImportedRepeat: !edit?.frequency, ...(edit ? {
        edited: { ...recurring.occurrenceDraft(entry, occurrence), ...edit }, ...(scope !== 'all' ? { newId: `${entry.id}-${day}` } : {}) } : { notify: true }) });
    },
    /** Saves a series that is only in the Life in a Google agenda, as its editor does. */
    async publishSeries(entry: Entry, day: string, edit: Partial<Entry>, inviteEmail?: string) {
      const occurrence = recurring.recurringOccurrence(entry, day);
      const edited = { ...recurring.occurrenceDraft(entry, occurrence), ...edit };
      await this.screen.publishSeries({ series: entry, original: entry, occurrence, scope: 'all', edited }, { sendInvites: !!inviteEmail, inviteEmail });
    },
  };
}

const single = (day: string, title: string) => ({ id: title.toLowerCase(), summary: title, start: at(day, '10:00'), end: at(day, '11:00') });
const series = (day: string, rule: string, title = 'Treino') => ({ ...single(day, title), recurrence: [`RRULE:${rule}`] });
const guests = [{ email: me, organizer: true, self: true, responseStatus: 'accepted' }, { email: 'colega@exemplo.com', responseStatus: 'accepted' }];

it('muda o dia de uma série no Google junto com a repetição, na série inteira e dali em diante', async () => {
  // "Toda segunda e quarta" goes one day ahead, and so do its last date and the day or week of the month.
  const moves = [
    ['Treino', '2035-03-05', 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20350404T130000Z', '2035-03-14', 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20350406T025959Z'],
    ['Revisão', '2035-03-13', 'FREQ=MONTHLY;BYDAY=2TU', '2035-04-10', 'FREQ=MONTHLY;BYDAY=2WE'],
    ['Aluguel', '2035-03-15', 'FREQ=MONTHLY;BYMONTHDAY=15', '2035-04-15', 'FREQ=MONTHLY;BYMONTHDAY=16'],
  ];
  for (const scope of ['all', 'following'] as const) {
    const google = new FakeGoogle({ id: me });
    for (const [title, day, rule] of moves) google.put(me, series(day, rule, title));
    const app = await life(google);
    for (const [title, , , day] of moves) await app.drag(await app.find(title), day, 1, scope);
    const drawn = await app.shows('2035-03-01', '2035-05-01');
    expect(drawn).toEqual(expect.arrayContaining(['2035-03-15 10:00 Treino', '2035-04-11 10:00 Revisão', '2035-04-16 10:00 Aluguel']));
    await app.settled();
    expect(google.writes().filter(item => item.method === (scope === 'all' ? 'PATCH' : 'POST')).map(item => item.body?.recurrence).sort())
      .toEqual(moves.map(([, , , , rule]) => [`RRULE:${rule}`]).sort());
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(drawn);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(drawn);
  }
});

it('o compromisso Finalizado que passa a se repetir no Google continua finalizado só no dia dele', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Plantão'));
  const app = await life(google);
  const plantao = await app.find('Plantão');
  await app.screen.save({ ...plantao, status: 'done' }, plantao);
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=3', 'Plantão'));
  await app.sync.syncGoogleCalendars();
  const items = app.model.occurrences(await app.find('Plantão'), DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-04-01', { zone }));
  expect(items.map(item => [item.day, app.model.isFinished(item)])).toEqual([['2035-03-05', true], ['2035-03-06', false], ['2035-03-07', false]]);
});

it('o toque dispensado de um evento do Google volta a valer quando ele muda de horário, na parte da série que mudou', async () => {
  const rings = { all: ['05 11:00', '12 11:00', '19 11:00'], this: ['12 11:00', '19 10:00'], following: ['12 11:00', '19 11:00'] };
  for (const scope of ['all', 'this', 'following'] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'));
    const app = await life(google);
    const treino = await app.find('Treino');
    const [alarm] = app.model.eventAlarms(treino);
    await app.screen.save({ ...treino, mode: 'alarm', alarms: [{ ...alarm, alarmOffset: 0, alarmSkipDay: '2035-03-05 2035-03-12' }] }, treino);
    await app.drag(await app.find('Treino'), '2035-03-12', 1 / 24, scope);
    await app.settled();
    expect(await app.alarms('2035-03-01')).toEqual(rings[scope].map(ring => `2035-03-${ring}`));
  }
});

it('desfazer o arrasto devolve também o toque dispensado, no Google e num compromisso só do Life', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Plantão'));
  const app = await life(google);
  const plantao = await app.find('Plantão');
  const alarms = [{ ...app.model.eventAlarms(plantao)[0], alarmOffset: 0, alarmSkipDay: '2035-03-05' }];
  await app.screen.save({ ...plantao, mode: 'alarm', alarms }, plantao);
  const local = { ...app.model.freshEntry('local', null, '2035-03-05'), title: 'Só no Life', mode: 'alarm' as const, alarms };
  await app.screen.save(local);
  for (const title of ['Plantão', 'Só no Life']) {
    const before = await app.find(title);
    const moved = await app.screen.moveTime({ entry: before, day: '2035-03-05' }, 3_600_000);
    if (typeof moved !== 'object') throw new Error('Não moveu.');
    expect((await app.find(title)).alarms![0].alarmSkipDay).toBe('');
    await app.settled();
    await app.screen.undoEdit(moved.before, moved.edited);
    await app.settled();
    expect(await app.find(title)).toMatchObject({ startTime: before.startTime, endTime: before.endTime, alarms: before.alarms });
  }
});

it('recusa mudar de dia a série com uma repetição que não diz para onde iria', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-01', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1'));
  const app = await life(google);
  await expect(app.drag(await app.find('Treino'), '2035-04-02', 1, 'all')).rejects.toThrow('Escolha também a nova repetição');
  await app.settled();
  expect(google.writes()).toEqual([]);
});

it('não divide nem encerra a série de outra pessoa, mesmo quando ela deixa os convidados modificarem', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), guestsCanModify: true, organizer: { email: 'colega@exemplo.com' },
    attendees: [{ email: 'colega@exemplo.com', organizer: true, responseStatus: 'accepted' }, { email: me, self: true, responseStatus: 'accepted' }] });
  const app = await life(google);
  await expect(app.drag(await app.find('Treino'), '2035-03-12', 1, 'following')).rejects.toThrow('Só quem organiza esta série');
  await expect(app.change(await app.find('Treino'), '2035-03-12', 'following')).rejects.toThrow('Só quem organiza esta série');
  await app.drag(await app.find('Treino'), '2035-03-12', 1, 'this');
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const expected = ['2035-03-05 10:00 Treino', '2035-03-13 10:00 Treino', '2035-03-19 10:00 Treino'];
  expect(google.shows(me, '2035-03-01', '2035-03-20')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(expected);
});

it('mostra e toca no horário novo da série antes de o Google responder, e uma vez só depois', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  const app = await life(google);
  const training = await app.find('Treino');
  await app.screen.save({ ...app.model.changeEntryAlert(training, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, training);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-12', 'all', { startTime: '07:00', endTime: '08:00' });
  await app.settled();
  const seen = async () => [await app.shows('2035-03-01', '2035-03-14'), (await app.alarms('2035-03-01T00:00')).slice(0, 2)];
  const expected = [['2035-03-05 07:00 Treino', '2035-03-12 07:00 Treino'], ['2035-03-05 06:30', '2035-03-12 06:30']];
  expect(await seen()).toEqual(expected);
  online();
  await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-03-14')).toEqual(expected[0]);
  expect(await seen()).toEqual(expected);
});

it('não deixa um evento recusado segurar os outros, e avisa na conta enquanto ele esperar por ele', async () => {
  const google = new FakeGoogle({ id: me });
  for (const title of ['Um', 'Dois', 'Três']) google.put(me, single('2035-03-05', title));
  const app = await life(google);
  const account = async () => (await app.storage.listGoogleAccounts())[0];
  const online = google.fail('offline', item => item.method === 'PATCH');
  for (const title of ['Um', 'Dois', 'Três']) { const entry = await app.find(title); await app.screen.save({ ...entry, title: `${title} novo` }, entry); }
  await app.settled();
  online();
  const first = (item: { method: string; path: string }) => item.method === 'PATCH' && item.path.endsWith('/um');
  const refused = google.fail({ status: 403, reason: 'forbidden' }, first);
  await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-03-31').map(line => line.slice(17)).sort()).toEqual(['Dois novo', 'Três novo', 'Um']);
  expect((await account()).problem).toContain('Confira a permissão');
  refused();

  // Google does not take it as it is: only the user can solve it, and the agendas keep arriving meanwhile.
  google.fail({ status: 400, reason: 'invalid' }, first);
  await app.sync.syncGoogleCalendars();
  const { syncedAt } = await account();
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.sync.syncGoogleCalendars();
  expect(google.writes().filter(first)).toHaveLength(3);
  expect(await account()).toMatchObject({ problem: 'Há uma alteração do Life que o Google não aceitou.', syncedAt: expect.any(Number) });
  expect((await account()).syncedAt).toBeGreaterThan(syncedAt!);
  await app.screen.cancelPublish((await app.find('Um novo')).id);
  await app.sync.syncGoogleCalendars();
  expect((await account()).problem).toBeNull();
});

it('manda de uma vez o que é salvo em seguida', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const before = google.requests.length;
  for (let day = 1; day <= 8; day++) {
    const entry = { ...app.model.freshEntry(`novo-${day}`, app.calendars[0].id, `2035-03-0${day}`), title: `Estadia ${day}` };
    await app.screen.publish(entry, false);
  }
  await app.settled();
  expect(google.shows(me, '2035-03-01', '2035-03-31')).toHaveLength(8);
  expect(google.requests.slice(before).filter(item => item.path === '/users/me/calendarList').length).toBeLessThanOrEqual(2);
});

it('leva da série encurtada as ocorrências mudadas à parte, mesmo que a internet caia no meio, sem avisar duas vezes', async () => {
  for (const edit of [undefined, { startTime: '18:00', endTime: '19:00', googleNotify: true }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), attendees: guests });
    for (const day of ['19', '26']) google.put(me, { ...single(`2035-03-${day}`, 'Treino mudado'), id: `treino_203503${day}T130000Z`, recurringEventId: 'treino',
      originalStartTime: at(`2035-03-${day}`, '10:00'), start: at(`2035-03-${day}`, '15:00'), end: at(`2035-03-${day}`, '16:00'), attendees: guests });
    const app = await life(google);
    let deletions = 0;
    google.fail('offline', item => item.method === 'DELETE' && ++deletions === 2);
    await app.change(await app.find('Treino'), '2035-03-12', 'following', edit);
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const left = ['2035-03-05 10:00 Treino', ...(edit ? ['2035-03-12 18:00 Treino', '2035-03-19 18:00 Treino', '2035-03-26 18:00 Treino'] : [])];
    expect(google.shows(me, '2035-03-01', '2035-03-31')).toEqual(left);
    expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(left);
    expect(google.emails.filter(line => line.startsWith('alteração'))).toEqual(['alteração colega@exemplo.com: Treino']);
    expect((await app.storage.listGoogleAccounts())[0].problem).toBeNull();
  }
});

const sent = (method: string) => (item: { method: string }) => item.method === method;
const written = (item: { method: string }) => item.method !== 'GET';

it('leva ao Google o que mudou enquanto o evento novo ainda ia para lá', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const publish = async (title: string, edit?: Partial<Entry>) => {
    await app.screen.publish({ ...app.model.freshEntry(title, app.calendars[0].id, '2035-03-05'), title, startTime: '09:00', endTime: '10:00', ...edit }, false);
    await app.settled();
  };
  const later = { startTime: '15:00', endTime: '16:00' };
  const correct = async (title: string) => { const entry = await app.find(title); await app.screen.save({ ...entry, ...later }, entry); };
  // Google has it at 9, but the answer got lost.
  google.fail('lost', sent('POST'), 1);
  await publish('Dentista');
  await correct('Dentista');
  await app.settled();
  // Changed while the request was on its way.
  google.fail(() => correct('Banco'), sent('POST'), 1);
  await publish('Banco');
  // Stopped after a lost answer, then sent again with another time.
  google.fail('lost', sent('POST'), 1);
  await publish('Mercado');
  await app.screen.cancelPublish((await app.find('Mercado')).id);
  await publish('Mercado', later);
  // Refused by Google: corrected, it goes at once.
  google.fail({ status: 400, reason: 'invalid' }, sent('POST'), 1);
  await publish('Feira');
  await correct('Feira');
  await app.settled();
  const expected = ['Banco', 'Dentista', 'Feira', 'Mercado'].map(title => `2035-03-05 15:00 ${title}`);
  expect(google.shows(me, '2035-03-01', '2035-03-31').sort()).toEqual(expected);
  await app.sync.syncGoogleCalendars();
  expect((await app.shows('2035-03-01', '2035-03-31')).sort()).toEqual(expected);
});

it('guarda a ocorrência mudada que ainda não foi, sem dobrar com a série que volta do Google', async () => {
  for (const undo of [false, true]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    const online = google.fail('offline', written);
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Só hoje', startTime: '18:00', endTime: '19:00' });
    await app.settled();
    // The series changes in Google meanwhile, and the Life has to read the whole agenda again.
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), summary: 'Treino novo' });
    google.calendar(me).defaultReminders = [{ method: 'popup', minutes: 5 }];
    google.expireCursors();
    await app.sync.syncGoogleCalendars();
    const waiting = ['2035-03-05 10:00 Treino novo', '2035-03-12 18:00 Só hoje', '2035-03-19 10:00 Treino novo'];
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(waiting);
    if (undo) await app.screen.cancelPublish((await app.find('Só hoje')).id);
    const left = undo ? waiting.map(line => line.replace('18:00 Só hoje', '10:00 Treino novo')) : waiting;
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(left);
    online();
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-03-20')).toEqual(left);
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(left);
  }
});

it('divide a série sem trazer de volta os dias excluídos, e só a encerra no Google quando a parte nova está lá', async () => {
  const days = (time: string, ...list: string[]) => list.map(day => `2035-03-${day} ${time} Curso`);
  const refused = { status: 400, reason: 'invalid' };
  for (const [problem, then] of [['offline', 'undo'], [refused, 'undo'], [refused, 'edit']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8', 'Curso'), colorId: '10',
      recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
    google.put(me, { id: 'curso_20350310T130000Z', recurringEventId: 'curso', originalStartTime: at('2035-03-10', '10:00'), status: 'cancelled' });
    const whole = days('10:00', '05', '07', '08', '09', '11', '12');
    const shows = async () => [google.shows(me, '2035-03-01', '2035-03-31'), await app.shows('2035-03-01', '2035-03-31')];
    const app = await life(google);
    expect(await shows()).toEqual([whole, whole]);
    const online = google.fail(problem, problem === 'offline' ? undefined : sent('POST'));
    await app.change(await app.find('Curso'), '2035-03-08', 'following', { startTime: '18:00', endTime: '19:00' });
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(await shows()).toEqual([whole, [...days('10:00', '05', '07'), ...days('18:00', '08', '09', '11', '12')]]);
    const part = (await app.entries()).find(entry => entry.googlePending)!;
    if (then === 'undo') {
      await app.screen.cancelPublish(part.id);
      online();
      await app.sync.syncGoogleCalendars();
      expect(await shows()).toEqual([whole, whole]);
      continue;
    }
    online();
    // Corrected before it went, the new part keeps its days and color.
    await app.screen.save({ ...part, startTime: '19:00', endTime: '20:00' }, part);
    await app.settled();
    const rest = days('19:00', '08', '09', '11', '12');
    expect(await shows()).toEqual([[...days('10:00', '05', '07'), ...rest], [...days('10:00', '05', '07'), ...rest]]);
    expect(google.writes().at(-2)?.body).toMatchObject({ colorId: '10' });
    // The first part gets no class more on the day it ended when its time changes.
    await app.change((await app.entries()).find(entry => entry.googleEventId === 'curso')!, '2035-03-05', 'all', { startTime: '07:00', endTime: '08:00' });
    await app.settled();
    expect(await shows()).toEqual([[...days('07:00', '05', '07'), ...rest], [...days('07:00', '05', '07'), ...rest]]);
  }
});

it('divide ou encerra a série que mudou de dia antes de a mudança chegar ao Google', async () => {
  for (const edit of [{ startTime: '18:00', endTime: '19:00' }, undefined]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    const online = google.fail('offline', written);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    if (!edit) online();
    await app.change(await app.find('Treino'), '2035-03-20', 'following', edit);
    const expected = ['2035-03-06 10:00 Treino', '2035-03-13 10:00 Treino', ...(edit ? ['2035-03-20 18:00 Treino', '2035-03-27 18:00 Treino'] : [])];
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(expected);
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(expected);
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(expected);
  }
});

it('passa a série para o dia inteiro com o fim e os dias excluídos', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...single('2035-03-05', 'Plantão'), recurrence: ['RRULE:FREQ=DAILY;UNTIL=20350309T130000Z', 'EXDATE;TZID=America/Sao_Paulo:20350307T100000'] });
  const app = await life(google);
  await app.change(await app.find('Plantão'), '2035-03-05', 'all', { allDay: true });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  expect(google.event(me, 'plantão')?.recurrence).toEqual(['RRULE:FREQ=DAILY;UNTIL=20350309', 'EXDATE;VALUE=DATE:20350307']);
  const expected = ['05', '06', '08', '09'].map(day => `2035-03-${day} 00:00 Plantão`);
  expect(google.shows(me, '2035-03-01', '2035-03-31')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(expected);
});

it('aceita o que mudou no Google no que não está esperando envio: o horário, o despertador e os convidados', async () => {
  const google = new FakeGoogle({ id: me });
  const invited = (...people: [string, string][]) => [guests[0], ...people.map(([name, responseStatus]) => ({ email: `${name}@exemplo.com`, responseStatus }))];
  const meeting = { ...single('2035-03-05', 'Consulta'), attendees: invited(['ana', 'needsAction']) };
  google.put(me, meeting);
  const app = await life(google);
  const edit = async (change: (entry: Entry) => Partial<Entry>) => {
    const entry = await app.find('Consulta');
    await app.screen.save({ ...entry, ...change(entry) }, entry);
    await app.settled();
  };
  await edit(entry => ({ ...app.model.changeEntryAlert(entry, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }));
  const online = google.fail({ status: 400, reason: 'invalid' }, sent('PATCH'));
  await edit(() => ({ description: 'Levar exames', googleGuests: 'ana@exemplo.com, bia@exemplo.com', googleNotify: true }));
  google.put(me, { ...meeting, start: at('2035-03-05', '08:00'), end: at('2035-03-05', '09:00'), attendees: invited(['ana', 'accepted'], ['colega', 'accepted']) });
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-05 08:00 Consulta']);
  expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-05 07:30']);
  online();
  // Sent again after "don't send": the last choice counts for all that waited.
  await edit(() => ({ location: 'Sala 2', googleNotify: false }));
  await app.sync.syncGoogleCalendars();
  expect(google.event(me, 'consulta')).toMatchObject({ description: 'Levar exames', location: 'Sala 2', start: at('2035-03-05', '08:00'),
    attendees: [...invited(['ana', 'accepted'], ['colega', 'accepted']), { email: 'bia@exemplo.com' }] });
  expect(google.emails).toEqual([]);
});

it('muda a série de agenda com o despertador de cada ocorrência, mesmo se a resposta do Google se perder', async () => {
  const other = 'outra@exemplo.com';
  for (const answer of ['lost', 'silence', 'offline'] as const) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
    const app = await life(google);
    const beach = await app.find('Praia');
    await app.screen.save({ ...app.model.changeEntryAlert(beach, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, beach);
    const moving = (item: { path: string }) => item.path.endsWith('/move');
    google.fail(answer === 'offline' ? 'offline' : 'lost', moving, 1);
    // Without an answer to the check either, only the next sync can tell where the series is.
    const online = answer === 'lost' ? () => undefined : google.fail('offline', item => item.method === 'GET');
    const agenda = (id: string) => app.calendars.find(item => item.googleSource === id)!.id;
    const move = app.screen.moveCalendar((await app.find('Treino')).id, agenda(other));
    if (answer === 'lost') await move;
    else await expect(move).rejects.toThrow('O Life confere na próxima sincronização');
    await app.settled();
    online();
    for (let time = 0; time < 2; time++) {
      await app.sync.syncGoogleCalendars();
      const home = answer === 'offline' ? me : other;
      expect((await app.entries()).map(entry => [entry.title, entry.calendarId, entry.googlePush])).toEqual([['Treino', agenda(home), undefined], ['Praia', agenda(home), undefined]]);
      expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-12 09:30']);
      google.expireCursors();
    }
  }
});

it('muda juntos a agenda e o título de uma série que não mudou desde a primeira leitura, aberta nela ou numa ocorrência à parte', async () => {
  const other = 'outra@exemplo.com';
  const { afterMove } = await import('../core/editor/decisions');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  for (const opened of ['Treino', 'Praia']) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === other)!.id;
    const [before, original] = [await app.find('Treino'), await app.find(opened)];
    const occurrence = opened === 'Treino' ? recurringOccurrence(original, '2035-03-19') : undefined;
    const edited = { ...occurrenceDraft(original, occurrence, occurrence ? undefined : before), calendarId: agenda, title: 'Natação' };
    const moved = await app.screen.moveCalendar(before.id, agenda, false, original.recurrenceId);
    await app.screen.changeSeries(afterMove({ series: before, original, occurrence, scope: 'all', keepImportedRepeat: true, edited }, moved));
    await app.settled();
    google.expireCursors();
    await app.sync.syncGoogleCalendars();
    expect(google.event(other, 'treino')!.summary, opened).toBe('Natação');
    // Its notifications keep following Google, as before the move.
    expect(await app.find('Natação')).toMatchObject({ calendarId: agenda, googleAlertOverride: false });
    expect((await app.entries()).filter(entry => entry.googlePush)).toEqual([]);
  }
});

it('desfaz a mudança inteira: já enviada, com o envio no ar ou ainda sem internet', async () => {
  const other = 'outra@exemplo.com';
  const boss = { email: 'chefe@exemplo.com', organizer: true };
  const changes: Record<string, (entry: Entry, agenda: string) => Partial<Entry>> = {
    Reunião: () => ({ title: 'Outra', startTime: '15:00', endTime: '16:00', googleColorChoice: '11', googleGuests: 'colega@exemplo.com, nova@exemplo.com', optionalGuests: ['colega@exemplo.com'],
      guestPermissions: { modify: true, invite: true, seeList: true }, emailReminders: [60], includeInTimeline: false, googleNotify: true }),
    Convite: () => ({ googleResponse: { status: 'declined', email: me } }),
    Aula: () => ({ frequency: 'weekly', weekdays: [4] }),
    Almoço: () => ({ googleGuests: 'colega@exemplo.com' }),
    Viagem: (_entry, agenda) => ({ calendarId: agenda, location: 'Aeroporto' }),
  };
  for (const undone of ['sent', 'flying', 'offline'] as const) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, { ...single('2035-03-06', 'Reunião'), colorId: '7', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }, attendees: guests });
    google.put(me, { ...single('2035-03-07', 'Convite'), organizer: boss, attendees: [boss, { email: me, self: true, responseStatus: 'needsAction' }] });
    google.put(me, single('2035-03-08', 'Aula'));
    google.put(me, { ...single('2035-03-10', 'Almoço'), attendees: [...guests, { email: 'bia@exemplo.com', optional: true }] });
    google.put(me, single('2035-03-09', 'Viagem'));
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === other)!.id;
    for (const [title, change] of Object.entries(changes)) {
      const id = title.toLowerCase();
      const [there, before] = [google.event(me, id)!, await app.find(title)];
      const edited = { ...before, ...change(before, agenda) };
      const undo = () => app.screen.undoEdit(before, edited);
      if (edited.calendarId !== before.calendarId) {
        // Without internet the agenda does not change, so there is nothing to undo; on its way, the undo waits for it.
        if (undone !== 'sent') continue;
        await app.screen.moveCalendar(before.id, edited.calendarId!, true);
        edited.googleSource = other;
      }
      const online = undone === 'offline' ? google.fail('offline', written) : undone === 'flying' ? google.fail(undo, sent('PATCH'), 1) : () => undefined;
      await app.screen.save(edited, before);
      await app.settled();
      if (undone !== 'flying') await undo();
      await app.settled();
      online();
      for (let time = 0; time < 2; time++) await app.sync.syncGoogleCalendars();
      const { etag: _etag, organizer: _organizer, ...back } = there;
      expect(google.event(me, id), `${title}, ${undone}`).toMatchObject(back);
      expect(google.event(me, id)!.recurrence ?? []).toEqual([]);
      // Notifications that follow Google: said so, or not said, is the same. One that changed agenda is found as one of the Life.
      const { googleDetails, ...own } = { googleAlertOverride: false, googleCreated: true, ...await app.find(title) };
      const { googleDetails: details, ...record } = { googleAlertOverride: false, googleCreated: true, ...before };
      expect(own, `${title}, ${undone}`).toEqual(record);
      expect([googleDetails!.colorId, googleDetails!.reminders, googleDetails!.usesDefaultReminders]).toEqual([details!.colorId, details!.reminders, details!.usesDefaultReminders]);
    }
    // Whoever heard of the change hears that it was taken back.
    expect(google.emails.filter(line => line.includes('nova@'))).toEqual(undone === 'offline' ? [] : ['alteração nova@exemplo.com: Outra']);
  }
});

it('leva inteira ao Google a série que só existia no Life, com os mesmos dias, status e despertadores', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const agenda = (id: string): Calendar => ({ id, name: id, color: '#60a5fa', mode: 'silent', visible: true });
  for (const id of ['casa', 'sítio']) await app.storage.saveCalendar(agenda(id));
  const { model } = app;
  const rules: [string, Partial<Entry>][] = [
    ['Curso', { frequency: 'weekly', weekdays: [2, 4], until: '2035-04-20', guests: 'ana@exemplo.com' }],
    ['Remédio', { frequency: 'daily', count: 30, until: '2035-04-04', allDay: true }],
  ];
  for (const [title, rule] of rules) {
    const entry = { ...model.freshEntry(title, 'casa', '2035-03-06'), title, startTime: '10:00', endTime: '11:00', ...rule };
    await app.screen.save({ ...model.changeEntryAlert(entry, undefined, 'alarm', true), alarms: [model.newEventAlarm('primary', { alarmOffset: 30, alarmTime: '08:00' })] });
    const of = async (id: string) => (await app.entries()).find(item => item.id === id)!;
    // One day out, one at another time, all of it a day ahead, and later on from a day.
    await app.change(await of(title), '2035-03-08', 'this');
    await app.change(await of(title), '2035-03-13', 'this', { title: `${title} mudado`, ...(rule.allDay ? {} : { startTime: '15:00', endTime: '16:00' }) });
    await app.change(await of(title), '2035-03-06', 'all', { startDay: '2035-03-07', endDay: '2035-03-07', calendarId: 'sítio' });
    expect((await app.entries()).filter(item => item.title.startsWith(title)).map(item => item.calendarId)).toEqual(['sítio', 'sítio']);
    await app.change(await of(title), '2035-03-21', 'following', { title: `${title} novo`, ...(rule.allDay ? {} : { startTime: '18:00', endTime: '19:00' }) });
    await app.screen.save({ ...await of(title), occurrenceStatuses: { '2035-03-16': 'done' } });
  }
  const seen = async () => {
    const items = (await app.entries()).flatMap(entry => model.occurrences(entry, DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-05-01', { zone })));
    return { shows: await app.shows('2035-03-01', '2035-05-01'), alarms: await app.alarms('2035-03-01T00:00'),
      done: items.filter(item => model.eventStatus(item.entry, model.occurrenceStatusKey(item)) === 'done').map(item => `${item.day} ${item.entry.title}`).sort() };
  };
  const before = await seen();
  expect(before.done).toEqual(['2035-03-16 Curso', '2035-03-16 Remédio']);
  for (const [title] of rules) for (const [id, day] of [[title, '2035-03-16'], [`${title}-2035-03-21`, '2035-03-22']]) {
    const entry = (await app.entries()).find(item => item.id === id)!;
    await app.publishSeries(entry, day, { calendarId: app.calendars[0].id }, title === 'Curso' ? me : undefined);
  }
  expect(await seen()).toEqual(before);
  await app.settled();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(before.shows);
  // The day changed on its own went too, with the guests the user confirmed.
  expect(google.emails.sort()).toEqual(['', ' mudado', ' novo'].map(part => `convite ana@exemplo.com: Curso${part}`));
  google.expireCursors();
  await app.sync.syncGoogleCalendars();
  expect(await seen()).toEqual(before);
});

it('a cópia de uma série vai ao Google sem o dia excluído e com o dia mudado à parte no horário dos outros, seja a série do Life ou do Google', async () => {
  const { copyToSave, duplicateEntry } = await import('../core/editor/duplicateEntry');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  for (const owner of ['life', 'google']) {
    const google = new FakeGoogle({ id: me });
    if (owner === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;UNTIL=20350309T130000Z'));
    const app = await life(google);
    if (owner === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', zone, startTime: '10:00', endTime: '11:00', frequency: 'daily', until: '2035-03-09' });
    }
    await app.change(await app.find('Treino'), '2035-03-07', 'this');
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Corrida', startTime: '18:00', endTime: '19:00' });
    const copied = async () => {
      const treino = await app.find('Treino');
      const copy = duplicateEntry(occurrenceDraft(treino, recurringOccurrence(treino, '2035-03-06')), 'copia', await app.storage.loadSeries(treino.id));
      return copyToSave(copy, { ...copy, title: 'Cópia', calendarId: app.calendars[0].id, startTime: '15:00', endTime: '16:00' });
    };
    // Also before Google has the changed day.
    const waiting = await copied();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect((await copied()).recurrenceRange).toEqual(waiting.recurrenceRange);
    await app.screen.publish(await copied(), false);
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const days = ['06', '08', '09'].map(day => `2035-03-${day} 15:00 Cópia`);
    const copies = (lines: string[]) => lines.filter(line => line.endsWith('Cópia'));
    expect(copies(google.shows(me, '2035-03-01', '2035-04-01'))).toEqual(days);
    expect(copies(await app.shows('2035-03-01', '2035-04-01'))).toEqual(days);
  }
});

it('a cópia feita com o editor aberto já tem o que foi salvo antes dela, no dia aberto e no alcance escolhido na série', async () => {
  const { googleColorId, googleEventColors } = await import('../core/googleCalendar/update');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;UNTIL=20350309T130000Z'));
  google.put(me, { ...single('2035-03-05', 'Plantão'), attendees: guests });
  const app = await life(google);
  google.fail('offline');

  const plantao = await app.find('Plantão');
  const [{ color }] = googleEventColors;
  await app.screen.save({ ...plantao, title: 'Plantão novo', color, googleColorChoice: googleColorId(color), googleGuests: 'colega@exemplo.com, outra@exemplo.com', emailReminders: [60] }, plantao);
  const copy = await app.screen.copy(plantao, {});
  expect(copy).toMatchObject({ title: 'Plantão novo', color, guests: 'colega@exemplo.com, outra@exemplo.com', emailReminders: [60], googleSource: undefined, googlePush: undefined });
  expect((await app.entries()).some(entry => entry.id === copy.id)).toBe(false);

  const edit = { title: 'Corrida', startTime: '18:00', endTime: '19:00' };
  const drawn = (entry: Entry) => app.model.occurrences(entry, DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-04-01', { zone }))
    .map(item => `${item.start.toFormat('dd HH:mm')} ${item.entry.title}`);
  await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent', visible: true });
  await app.screen.save({ ...app.model.freshEntry('yoga', 'casa', '2035-03-05'), title: 'Yoga', zone, startTime: '10:00', endTime: '11:00', frequency: 'daily', until: '2035-03-09' });
  for (const id of [(await app.find('Treino')).id, 'yoga']) {
    const read = async () => (await app.entries()).find(entry => entry.id === id)!;
    const copied = async (day: string, scope: RecurringScope) => {
      const series = await read();
      await app.change(series, day, scope, edit);
      const occurrence = recurringOccurrence(series, day);
      return drawn(await app.screen.copy({ ...occurrenceDraft(series, occurrence), ...edit }, { change: { series, original: series, occurrence, scope, newId: `${id}-${day}` } }));
    };
    expect(await copied('2035-03-07', 'this')).toEqual(['07 18:00 Corrida']);
    expect(await copied('2035-03-08', 'following')).toEqual(['08 18:00 Corrida', '09 18:00 Corrida']);
    expect(await copied('2035-03-06', 'all')).toEqual(['06 18:00 Corrida', '07 18:00 Corrida']);
  }
});

it('exclui a ocorrência à parte de uma série com uma mudança que ainda não foi enviada', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;COUNT=3;BYDAY=MO'));
  google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
  const app = await life(google);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Natação' });
  await app.settled();
  online();
  await app.screen.changeSeries({ series: await app.find('Natação'), original: await app.find('Praia'), scope: 'this', notify: false });
  await app.settled();
  for (let round = 0; round < 2; round++) await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(['2035-03-05 10:00 Natação', '2035-03-19 10:00 Natação']);
});

it('exclui "até uma data" a partir de um dia adiado que ainda não foi ao Google, e ele não volta quando outra mudança da série é desfeita', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=8'));
  const app = await life(google);
  const patching = google.fail('offline', ({ method }) => method === 'PATCH');
  await app.drag(await app.find('Treino'), '2035-03-08', 2, 'this');
  await app.settled();
  const entries = await app.entries();
  await app.screen.changeSeries({ series: entries.find(entry => entry.icalSeries)!, original: entries.find(entry => entry.icalParentId)!, scope: 'until', untilDay: '2035-03-11', notify: false });
  // The 9th comes before the day it was put off to.
  const left = ['05', '06', '07', '09', '12'].map(day => `2035-03-${day} 10:00 Treino`);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Corrida' });
  await app.settled();
  await app.screen.cancelPublish((await app.find('Corrida')).id);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
  patching();
  online();
  await endsWith(app, google, left);
});

it('salva a série com o envio interrompido, uma ou duas vezes, sem trazer de volta o dia movido ou excluído, com ou sem outra mudança', async () => {
  for (const [edit, again] of [[{}], [{ title: 'Ioga', startTime: '11:00', endTime: '12:00' }], [{}, true], [{ title: 'Ioga', startTime: '11:00', endTime: '12:00' }, true]] as [Partial<Entry>, boolean?][]) {
    const google = new FakeGoogle({ id: me });
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === me)!.id;
    const online = google.fail('offline');
    await app.screen.publish({ ...app.model.freshEntry('yoga', agenda, '2035-03-05'), title: 'Yoga', startTime: '10:00', endTime: '11:00', zone, frequency: 'weekly', weekdays: [1], mode: 'silent' }, false);
    await app.settled();
    await app.screen.cancelPublish('yoga');
    online();
    await app.drag(await app.find('Yoga'), '2035-03-12', 1, 'this');
    const kept = async () => (await app.entries()).find(entry => entry.id === 'yoga')!;
    await app.change(await kept(), '2035-03-19', 'this');
    // Opened as its editor opens it, on the first day and with no occurrence chosen.
    const publish = async (edit: Partial<Entry>) => {
      const entry = await kept();
      await app.screen.publishSeries({ series: entry, original: entry, scope: 'all', edited: { ...entry, ...edit } }, {});
    };
    if (again) {
      const back = google.fail('offline');
      await publish({});
      await app.settled();
      await app.screen.cancelPublish('yoga');
      back();
    }
    await publish(edit);
    const [title, time] = edit.title ? [edit.title, edit.startTime] : ['Yoga', '10:00'];
    // The day moved on its own already left the series in the first try.
    const days = ['2035-03-05', '2035-03-13', '2035-03-26'].map(day => again && day === '2035-03-13' ? `${day} 10:00 Yoga` : `${day} ${time} ${title}`);
    await app.settled();
    for (let round = 0; round < 3; round++) await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(days);
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(days);
  }
});

/** The Life and Google end with the same days, and nothing is left waiting. */
async function endsWith(app: Awaited<ReturnType<typeof life>>, google: FakeGoogle, expected: string[]) {
  await app.settled();
  for (let i = 0; i < 3; i++) await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
  expect((await app.entries()).filter(entry => entry.googlePush)).toEqual([]);
}
const writing = ({ method }: { method: string }) => method !== 'GET';

it('ao mudar só o fim ou a repetição da série, os dias excluídos ou mudados à parte seguem fora dela, antes mesmo de sincronizar', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8'), recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-07', 'this');
  await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Corrida' });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const days = (...list: string[]) => ['2035-03-05 10:00 Treino', '2035-03-08 10:00 Corrida', ...list.map(day => `2035-03-${day} 10:00 Treino`)];
  for (const [edit, left] of [[{}, days('09', '10', '11', '12', '13', '14')],
    [{ frequency: 'weekly', weekdays: [1, 2, 3, 4, 5] }, days('09', '12', '13', '14')]] as [Partial<Entry>, string[]][]) {
    const online = google.fail('offline');
    await app.change(await app.find('Treino'), '2035-03-09', 'all', { frequency: 'daily', until: '2035-03-14', ...edit });
    await app.settled();
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
    online();
    await endsWith(app, google, left);
  }
});

it('sem internet, mudar o fim e depois mover a série, ou o contrário, leva junto o dia excluído na regra', async () => {
  const end = { frequency: 'daily', until: '2035-03-11' } as const;
  for (const [edits, days, time] of [[['end', 'move'], ['06', '08', '09', '10', '11', '12'], '10:00'], [['move', 'end'], ['06', '08', '09', '10', '11'], '10:00'],
    [['hour', 'end'], ['05', '07', '08', '09', '10', '11'], '11:00']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8'), recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
    const app = await life(google);
    const online = google.fail('offline');
    for (const edit of edits) {
      const entry = await app.find('Treino');
      await (edit === 'move' ? app.drag(entry, '2035-03-09', 1, 'all') : app.change(entry, '2035-03-09', 'all', edit === 'end' ? end : { startTime: '11:00', endTime: '12:00' }));
      await app.settled();
    }
    const left = days.map(day => `2035-03-${day} ${time} Treino`);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
    online();
    await endsWith(app, google, left);
  }
});

it('muda ou exclui só dali em diante a série que mudou de dia e ainda não foi enviada', async () => {
  for (const edit of [undefined, { title: 'Corrida' }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=4'));
    const app = await life(google);
    const online = google.fail('offline', writing);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    online();
    await app.change(await app.find('Treino'), '2035-03-07', 'following', edit);
    await endsWith(app, google, ['2035-03-06 10:00 Treino', ...edit ? ['07', '08', '09'].map(day => `2035-03-${day} 10:00 Corrida`) : []]);
  }
});

it('leva a ocorrência depois da mudança da série que ainda esperava, mesmo que o primeiro envio falhe', async () => {
  const weekly = { frequency: 'weekly', weekdays: [1], until: '2035-03-26' } as const;
  for (const repeats of [true, false]) for (const removed of [true, false]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, repeats ? series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4') : single('2035-03-05', 'Treino'));
    const app = await life(google);
    const online = google.fail('offline');
    const training = await app.find('Treino');
    if (repeats) await app.change(training, '2035-03-12', 'all', { startTime: '07:00', endTime: '08:00' });
    else await app.screen.save({ ...training, ...weekly, weekdays: [1] }, training);
    if (!removed) await app.change(await app.find('Treino'), '2035-03-12', 'this', { startTime: '18:00', endTime: '19:00' });
    await app.settled();
    online();
    if (removed) await app.change(await app.find('Treino'), '2035-03-12', 'this');
    else google.fail({ status: 429, reason: 'rateLimitExceeded' }, writing, 1);
    const time = repeats ? '07:00' : '10:00';
    await endsWith(app, google, [`2035-03-05 ${time} Treino`, ...removed ? [] : ['2035-03-12 18:00 Treino'], `2035-03-19 ${time} Treino`, `2035-03-26 ${time} Treino`]);
  }
});

const daysMovedInARow = async (movedDays: FakeGoogle['movedDays']) => {
  for (const kept of ['no', 'deleted', 'changed'] as const) {
    const google = new FakeGoogle({ id: me });
    google.movedDays = movedDays;
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
    const app = await life(google);
    if (kept !== 'no') await app.change(await app.find('Treino'), '2035-03-08', 'this', kept === 'changed' ? { title: 'Prova', startTime: '12:00', endTime: '13:00' } : undefined);
    await app.settled();
    const online = google.fail('offline', writing);
    // Each change waits for the sending that the one before started, which notes on the event why it could not go.
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Corrida' });
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Natação', mode: 'alarm', alarmEnabled: true, alarmOffset: 30 });
    const drawn = await app.shows('2035-03-01', '2035-05-01');
    expect(drawn).toEqual(['06 10:00 Treino', '07 10:00 Corrida', '08 10:00 Natação', ...kept === 'changed' ? ['08 12:00 Prova'] : [],
      ...kept === 'no' ? ['09 10:00 Treino'] : [], '10 10:00 Treino', '11 10:00 Treino'].map(line => `2035-03-${line}`));
    await app.settled();
    online();
    // The series arrives, and one of them only the next time.
    google.fail({ status: 429, reason: 'rateLimitExceeded' }, item => writing(item) && item.path.includes('_'), 1);
    // Google starts over the day it kept apart, which the series draws again.
    await endsWith(app, google, movedDays === 'goAlong' ? drawn : ['06 10:00 Treino', '07 10:00 Corrida', '08 10:00 Natação',
      '09 10:00 Treino', '10 10:00 Treino', '11 10:00 Treino'].map(line => `2035-03-${line}`));
    expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-08 09:30']);
  }
};
// Two cases: together they take longer than one may on a busy computer.
it('leva os dias seguidos mudados depois de a série diária mudar de dia, também quando o Google já tem o dia seguinte à parte', () => daysMovedInARow('startOver'));
it('leva os dias seguidos mudados também quando o Google leva junto com a série o dia que ele já tinha à parte', () => daysMovedInARow('goAlong'));

it('não perde o que mudou no dia que o Google já tinha à parte quando a série também muda de dia', async () => {
  for (const movedDays of ['startOver', 'goAlong'] as const) {
    const google = new FakeGoogle({ id: me });
    google.movedDays = movedDays;
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
    await app.change(await app.find('Treino'), '2035-03-19', 'this', { title: 'Simulado' });
    await app.settled();
    const online = google.fail('offline', writing);
    const apart = await app.find('Prova');
    await app.screen.save({ ...apart, title: 'Prova final' }, apart);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    online();
    google.fail({ status: 500, reason: 'backendError' }, writing, 1);
    // Only what had not reached Google yet goes over the days it starts over.
    await endsWith(app, google, ['2035-03-06 10:00 Treino', '2035-03-12 10:00 Prova final',
      movedDays === 'goAlong' ? '2035-03-19 10:00 Simulado' : '2035-03-20 10:00 Treino', '2035-03-27 10:00 Treino']);
  }
});

it('mostra a série inteira que andou como o Google a deixou assim que ela chega lá', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-06', 'this', { title: 'Prova' });
  await app.change(await app.find('Treino'), '2035-03-08', 'this');
  await app.settled();
  await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
  await app.settled();
  const drawn = ['06', '07', '08', '09', '10'].map(day => `2035-03-${day} 10:00 Treino`);
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(drawn);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(drawn);
});

it('a série que voltou para a hora de antes com um fim novo, e cuja resposta se perdeu, não deixa para trás o dia mudado depois do fim', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-10', 'this', { title: 'Praia' });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const online = google.fail('offline');
  await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
  await app.drag(await app.find('Treino'), '2035-03-06', -1, 'all');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'daily', until: '2035-03-07' });
  await app.settled();
  online();
  google.fail('lost', ({ method }) => method === 'PATCH', 1);
  await app.sync.sendQueuedGoogleCreation();
  await endsWith(app, google, ['05', '06', '07'].map(day => `2035-03-${day} 10:00 Treino`));
});

it('mostra os dias certos da série que já mudou no Google, mas cuja resposta se perdeu', async () => {
  for (const edit of [undefined, { title: 'Corrida' }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-08', 'this');
    google.fail('lost', writing, 1);
    const online = google.fail('offline', writing);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    await app.sync.syncGoogleCalendars();
    if (edit) await app.change(await app.find('Treino'), '2035-03-07', 'following', edit);
    // Google brings back the day deleted in a series that moves, and the Life shows it even before the change goes again.
    const expected = ['06', '07', '08', '09', '10', '11'].map(day => `2035-03-${day} 10:00 ${edit && day > '06' ? edit.title : 'Treino'}`);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
    await app.settled();
    online();
    await endsWith(app, google, expected);
  }
});

it('leva o dia mudado antes da repetição nova que não tem esse dia', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  const app = await life(google);
  const online = google.fail('offline', writing);
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Só hoje' });
  const training = await app.find('Treino');
  await app.screen.save({ ...training, icalSchedule: undefined, icalSeries: undefined, frequency: 'monthly', weekdays: [] }, training);
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-05 10:00 Treino', '2035-03-12 10:00 Só hoje', '2035-04-05 10:00 Treino']);
});

it('convida para o dia mudado à parte quem entrou na série que ainda esperava', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'), attendees: guests });
  const app = await life(google);
  const online = google.fail('offline', writing);
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { googleGuests: 'colega@exemplo.com, nova@exemplo.com' });
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-05 10:00 Treino', '2035-03-12 10:00 Prova', '2035-03-19 10:00 Treino']);
  for (const title of ['Treino', 'Prova']) expect((await app.find(title)).googleDetails?.attendees?.map(guest => guest.email)).toContain('nova@exemplo.com');
});

it('muda ou exclui pelo Assistente só um dia da série do Google, depois de aprovado, e nada muda sem internet', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), attendees: guests });
  const app = await life(google);
  const { approveAction } = await import('../core/assistant/approveAction');
  const { previewEdit } = await import('../core/assistant/actions');
  const { googleOccurrenceBlock, guestsToAsk } = await import('../core/assistant/googleRules');
  const scope = { profile: 'google:teste', account: 'conta' };
  const calendar = app.calendars.find(item => item.googleSource === me)!;
  const propose = async (operation: 'edit' | 'delete', targetDay: string, changes?: Record<string, unknown>, notify?: boolean) => {
    const { pending } = await app.storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
    const action = { kind: 'event' as const, operation, selector: { targetTitle: 'Treino', targetDay }, ...(changes ? { changes } : {}), scope: 'this' as const };
    await app.storage.updateChatReply(scope, { ...pending, status: 'complete', text: '', action: { ...action, state: 'pending' } });
    const [target] = (await app.storage.loadAssistantTargets(action)).items;
    const parent = target!.entry.icalParentId ? await app.storage.loadAssistantParent(target!.entry.icalParentId) : undefined;
    const approval = { targetId: target!.entry.id, targetRevision: target!.revision, parentRevision: parent?.revision, scope: 'this' as const,
      occurrenceDay: target!.occurrenceDay, occurrenceKey: target!.occurrenceKey, notify };
    const draft = operation === 'edit' ? { ...previewEdit(action, target!.entry, parent?.entry, approval, DateTime.local(), calendar), calendarId: target!.entry.calendarId } : undefined;
    const block = googleOccurrenceBlock({ target: target!.entry, series: parent?.entry ?? target!.entry, calendar, scope: 'this', changes, detail: target!.detail, draft });
    return { block, asked: guestsToAsk(target!.detail, calendar, draft), message: pending.id,
      approve: () => approveAction(scope, pending.id, { ...approval, ...(draft ? { editSnapshot: JSON.stringify(draft) } : {}) }) };
  };

  const later = await propose('edit', '2035-03-12', { startTime: '15:00' }, true);
  expect(later).toMatchObject({ block: undefined, asked: ['colega@exemplo.com'] });
  expect(await later.approve()).toMatchObject({ action: { state: 'confirmed', result: { message: expect.stringMatching(/fila de envio ao Google Agenda. Só este evento/) } } });
  await app.sync.sendQueuedGoogleCreation();
  expect(google.emails).toEqual(['alteração colega@exemplo.com: Treino']);
  // The day already kept apart changes again, on its own.
  await (await propose('edit', '2035-03-12', { title: 'Treino leve' })).approve();
  await app.sync.sendQueuedGoogleCreation();

  // Without internet nothing changes and the card goes on waiting.
  const gone = await propose('delete', '2035-03-19');
  const offline = vi.fn(async () => { throw new TypeError('Network request failed'); });
  vi.stubGlobal('fetch', offline);
  await expect(gone.approve()).rejects.toThrow(/Confira a internet/);
  expect(offline).toHaveBeenCalled();
  expect(await app.shows('2035-03-19', '2035-03-20')).toEqual(['2035-03-19 10:00 Treino']);
  vi.stubGlobal('fetch', google.fetch);
  expect(await gone.approve()).toMatchObject({ action: { state: 'confirmed', result: { message: 'Compromisso excluído do Life e do Google Agenda. Só este evento.' } } });

  const left = ['2035-03-05 10:00 Treino', '2035-03-12 15:00 Treino leve', '2035-03-26 10:00 Treino'];
  expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(left);
  expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(left);
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(left);

  // The status of one day stays in the Life: nobody is asked about e-mails, Google hears nothing and "Desfazer" takes it back.
  const done = await propose('edit', '2035-03-26', { status: 'done' });
  expect(done).toMatchObject({ block: undefined, asked: [] });
  expect(await done.approve()).toMatchObject({ action: { state: 'confirmed', undo: [{}], result: { message: 'Compromisso atualizado no Life. Só este evento.' } } });
  expect(Object.values((await app.find('Treino')).occurrenceStatuses ?? {})).toEqual(['done']);
  expect(await app.storage.listGooglePushJobs(me)).toEqual([]);
  expect(await app.storage.undoApproval(scope, done.message)).toMatchObject({ action: { state: 'undone' } });
  expect((await app.find('Treino')).occurrenceStatuses).toBeUndefined();
  // A day already marked and then kept apart takes the new status, and not the one it had.
  await (await propose('edit', '2035-04-02', { status: 'inProgress' })).approve();
  await (await propose('edit', '2035-04-02', { status: 'done', title: 'Treino final' })).approve();
  expect((await app.find('Treino final')).status).toBe('done');
  await app.sync.sendQueuedGoogleCreation();
  expect((await propose('edit', '2035-04-02', { status: 'pending' })).asked).toEqual([]);
  // A day kept apart also leaves alone.
  await (await propose('delete', '2035-04-02')).approve();
  expect(google.shows(me, '2035-03-26', '2035-04-10')).toEqual(['2035-03-26 10:00 Treino', '2035-04-09 10:00 Treino']);
  expect(await app.shows('2035-03-26', '2035-04-10')).toEqual(['2035-03-26 10:00 Treino', '2035-04-09 10:00 Treino']);

  // What is not of one day, or not of Google, is said before the approval, and refused if it came anyway.
  const alarm = await propose('edit', '2035-03-26', { wake: true });
  expect(alarm.block).toMatch(/fica só no Life e vale para a série toda/);
  await expect(alarm.approve()).rejects.toThrow(/preferências do Life valem para todos/);
  const repeat = await propose('edit', '2035-03-26', { frequency: 'daily' });
  expect(repeat.block).toMatch(/Num dia de uma série do Google/);
  await expect(repeat.approve()).rejects.toThrow(/Num dia de uma série do Google/);
});

it('desfaz do que o Assistente aprovou só o que ficou no Life, e diz o que já foi ao Google', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Consulta'));
  google.put(me, single('2035-03-06', 'Prova'));
  const app = await life(google);
  const { prepareBatch } = await import('../core/assistant/batch');
  const { undoReach } = await import('../core/assistant/undo');
  const { creationDefaults } = await import('../core/settings/creationDefaults');
  const scope = { profile: 'google:teste', account: 'conta' };
  const [consulta, prova] = [await app.find('Consulta'), await app.find('Prova')];
  const items = prepareBatch('update_events', { items: [{ id: consulta.id, status: 'done', alarms: [{ offset: 15 }] }, { id: prova.id, title: 'Prova final' }] }, {
    now: DateTime.local(), calendars: app.calendars, defaults: creationDefaults(), newId: () => 'sino', records: await app.storage.loadAssistantRecords([consulta.id, prova.id]) });
  const { pending } = await app.storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
  await app.storage.updateChatReply(scope, { ...pending, status: 'complete', batch: { state: 'pending', items } });
  const approved = await app.storage.resolveAssistantBatch(scope, pending.id, [0, 1]);
  expect(undoReach(approved as { batch: { state: 'confirmed'; items: typeof items } })).toEqual({ back: 1, text: 'Desfazer traz de volta 1 item. 1 item já foi ao Google Agenda e não volta.' });
  await app.sync.sendQueuedGoogleCreation();
  // Another change of Google in between stays; only what the approval changed in the Life goes back.
  google.put(me, { ...single('2035-03-05', 'Consulta'), location: 'Sala 9' });
  await app.sync.syncGoogleCalendars();
  expect(await app.storage.undoApproval(scope, pending.id)).toMatchObject({ batch: { result: expect.stringMatching(/^Desfeito.*1 item já foi ao Google Agenda e não volta\.$/) } });
  const back = await app.find('Consulta');
  expect(back).toMatchObject({ location: 'Sala 9', mode: consulta.mode });
  expect([back.status, back.alarms]).toEqual([consulta.status, consulta.alarms]);
  expect(await app.find('Prova final')).toBeDefined();
});

it('mantém as semanas da série de 15 em 15 dias que muda de dia', async () => {
  for (const days of [-1, 3]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=6'));
    const app = await life(google);
    await app.drag(await app.find('Treino'), '2035-03-05', days, 'all');
    const drawn = ['2035-03-05', '2035-03-09', '2035-03-19', '2035-03-23', '2035-04-02', '2035-04-06'].map(day => `${DateTime.fromISO(day).plus({ days }).toISODate()} 10:00 Treino`);
    await endsWith(app, google, drawn);
  }
});

it('encerra a série com o que mudou à parte mesmo sem a resposta do Google, e a repetição nova não herda esse fim', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=6'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-04-02', 'this', { startTime: '18:00', endTime: '19:00' });
  await app.settled();
  google.fail('lost', writing, 1);
  await app.change((await app.entries()).find(entry => !entry.icalParentId)!, '2035-03-19', 'following');
  const online = google.fail('offline');
  const training = await app.find('Treino');
  await app.screen.save({ ...training, icalSchedule: undefined, icalSeries: undefined, frequency: 'weekly', weekdays: [1], until: '2035-04-09' }, training);
  // The day changed on its own was deleted with the end of the series, and stays out in Google too.
  const expected = ['2035-03-05', '2035-03-12', '2035-03-19', '2035-03-26', '2035-04-09'].map(day => `${day} 10:00 Treino`);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expect.arrayContaining(expected));
  await app.settled();
  online();
  await endsWith(app, google, expected);
});

it('salva o que mudou no compromisso aberto sem desfazer o que mudou no Google', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Consulta'));
  const app = await life(google);
  const opened = await app.find('Consulta');
  await google.fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(me)}/events/consulta`,
    { method: 'PATCH', body: JSON.stringify({ location: 'Sala 2', start: at('2035-03-06', '15:00'), end: at('2035-03-06', '16:00') }) });
  await app.sync.syncGoogleCalendars();
  await app.screen.save({ ...opened, title: 'Consulta médica' }, opened);
  await endsWith(app, google, ['2035-03-06 15:00 Consulta médica']);
  expect((await app.find('Consulta médica')).location).toBe('Sala 2');
});

/** Android at 9:35 of a day: the 9:30 ring of `id` snoozed until 9:41 and the one of the next day, of `tomorrow`, already dismissed. */
function androidAt(day: string, id: string, tomorrow = id) {
  const ring = DateTime.fromISO(`${day}T09:30`, { zone });
  vi.useFakeTimers({ now: +ring.plus({ minutes: 5 }), toFake: ['Date'] });
  const snoozed = { source: id, original: +ring, at: +ring.plus({ minutes: 11 }) };
  const dismissed = { id: '', source: tomorrow, at: +ring.plus({ days: 1 }) };
  let quiet = [dismissed];
  let waits = [snoozed];
  let next: string | undefined;
  type Alarm = { id: string; source: string; at: number; mode: string };
  const replacePlan = async (plan: string, signatures: string, _pauses: string, _now: number, _renew: number, verdicts: string) => {
    const said = JSON.parse(verdicts) as Record<string, boolean | Alarm>;
    waits = waits.flatMap(item => {
      const verdict = said[`${item.source}@${item.original}`];
      return verdict && (typeof verdict === 'object' ? verdict : item).source in JSON.parse(signatures) ? [{ ...item, ...(typeof verdict === 'object' ? { source: verdict.source } : {}) }] : [];
    });
    const jobs = (JSON.parse(plan) as Alarm[]).filter(job => job.mode === 'alarm');
    // It knows the dismissed ring by the identity the first plan gave it.
    dismissed.id ||= jobs.find(job => job.source === tomorrow && job.at === dismissed.at)!.id;
    const verdict = said[`${dismissed.source}@${dismissed.at}`];
    if (typeof verdict === 'object') Object.assign(dismissed, { id: verdict.id, source: verdict.source });
    const first = jobs.find(job => !quiet.some(item => job.id === item.id && job.at === item.at));
    next = first && DateTime.fromMillis(first.at, { zone }).toFormat('yyyy-MM-dd HH:mm');
  };
  const restoreDispensed = async (source: string) => { quiet = quiet.filter(item => item.source !== source); };
  const silenced: typeof waits = [];
  const dismissAlarm = async (source: string, at: number) => { silenced.push(...waits.filter(item => item.source === source && item.at === at)); waits = waits.filter(item => !silenced.includes(item)); return true; };
  const undoDismissal = async (source: string, at: number) => { waits.push(...silenced.filter(item => item.source === source && item.at === at)); return true; };
  const moveAlarm = async (source: string, original: number, at: number) => { waits = [...waits.filter(item => item.source !== source || item.original !== original), { source, original, at }]; return true; };
  const dispenseAgain = async (source: string, at: number) => { if (!quiet.length) quiet = [Object.assign(dismissed, { source, at })]; return true; };
  Object.assign(phone.alarms!, { replacePlan, restoreDispensed, dismissAlarm, undoDismissal, moveAlarm, dispenseAgain, heldRings: () => waits, dispensed: () => quiet, dismissals: () => [], reactivated: () => [], quickAlarms: () => [], eventNotices: async () => [] });
  return () => ({ snoozed: waits.map(item => item.source), dismissed: quiet[0]?.source, next });
}

it('"este e os seguintes" leva a soneca e a dispensa para a parte nova, no Life e no Google, e elas voltam se a divisão é desfeita', async () => {
  const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
  const cases: [string, string, Partial<Entry>?][] = [['life', '2035-03-07'], ['life', '2035-03-05'], ['google', '2035-03-07'], ['google', '2035-03-05'], ['offline', '2035-03-07'],
    // The same days under a new repetition.
    ['google', '2035-03-07', { frequency: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] }]];
  for (const [place, day, rule] of cases) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place !== 'life') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    const { id } = await app.find('Treino');
    const android = androidAt(day, id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    const after = DateTime.fromISO(day).plus({ days: 2 }).toISODate()!;
    await configureAlerts();
    expect(android(), place).toEqual({ snoozed: [id], dismissed: id, next: `${after} 09:30` });
    const online = place === 'offline' ? google.fail('offline') : undefined;
    await app.change(await app.find('Treino'), day, 'following', { title: 'Natação', ...rule });
    const swimming = (await app.find('Natação')).id;
    for (const sent of [false, true]) {
      if (sent) { await app.settled(); await app.sync.syncGoogleCalendars(); }
      await configureAlerts();
      expect(android(), `${place} ${day} ${sent}`).toEqual({ snoozed: [swimming], dismissed: swimming, next: `${after} 09:30` });
    }
    if (online) {
      await app.screen.cancelPublish(swimming);
      online();
      await configureAlerts();
      expect(android()).toEqual({ snoozed: [id], dismissed: id, next: `${after} 09:30` });
      // One occurrence apart, taken back before it went, does the same.
      const again = google.fail('offline');
      await app.change(await app.find('Treino'), day, 'this', { title: 'Praia' });
      const beach = (await app.find('Praia')).id;
      await configureAlerts();
      expect(android()).toEqual({ snoozed: [beach], dismissed: id, next: `${after} 09:30` });
      await app.settled();
      await app.screen.cancelPublish(beach);
      again();
      await configureAlerts();
      expect(android().snoozed).toEqual([id]);
    }
    // At another time it is no longer that ring.
    const last = (await app.entries()).find(entry => entry.id === android().dismissed)!;
    await app.change(last, day, 'following', { startTime: '15:00', endTime: '16:00' });
    await configureAlerts();
    expect(android(), `${place} ${day}`).toMatchObject({ snoozed: [], next: `${day} 14:30` });
    await app.settled();
    vi.useRealTimers();
  }
});

it('o dia mudado à parte leva a soneca e a dispensa quando a série troca de agenda ou muda de hora antes de ele chegar ao Google', async () => {
  const other = 'outra@exemplo.com';
  for (const change of ['agenda', 'time']) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=DAILY'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Treino'), mode: 'alarm', alarmOffset: 30 }, await app.find('Treino'));
    const online = change === 'time' ? google.fail('offline') : () => undefined;
    await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Praia' });
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Rio' });
    await app.settled();
    const ids = async () => [(await app.find('Praia')).id, (await app.find('Rio')).id];
    const [beach, river] = await ids();
    const android = androidAt('2035-03-07', beach!, river);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (change === 'agenda') await app.screen.moveCalendar((await app.find('Treino')).id, app.calendars.find(item => item.googleSource === other)!.id);
    else await app.change(await app.find('Treino'), '2035-03-09', 'all', { startTime: '10:10', endTime: '11:10' });
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const [beachNow, riverNow] = await ids();
    expect([beachNow, riverNow], change).not.toEqual([beach, river]);
    await configureAlerts();
    expect(android(), change).toEqual({ snoozed: [beachNow], dismissed: riverNow, next: `2035-03-09 09:${change === 'time' ? 40 : 30}` });
    await app.settled();
    vi.useRealTimers();
  }
});

it('a parte nova da série só leva a dispensa do mesmo dia dela, também quando é dividida de novo antes do plano, e a série que muda de dia não leva nenhuma', async () => {
  for (const place of ['life', 'google']) for (const change of ['moved', 'all moved', 'split twice']) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    const { id } = await app.find('Treino');
    const android = androidAt('2035-03-07', id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (change === 'moved') {
      // Today's goes to tomorrow, where only the one that was there had been dismissed.
      await app.change(await app.find('Treino'), '2035-03-07', 'following', { startDay: '2035-03-08', endDay: '2035-03-08' });
      await configureAlerts();
      expect(android(), place).toEqual({ snoozed: [], dismissed: id, next: '2035-03-08 09:30' });
    } else if (change === 'all moved') {
      // Tomorrow now rings today's, which nobody dismissed.
      await app.change(await app.find('Treino'), '2035-03-07', 'all', { startDay: '2035-03-08', endDay: '2035-03-08' });
      await configureAlerts();
      expect(android(), place).toEqual({ snoozed: [], dismissed: undefined, next: '2035-03-08 09:30' });
    } else {
      await app.change(await app.find('Treino'), '2035-03-07', 'following', { title: 'Natação' });
      await app.settled();
      await app.sync.syncGoogleCalendars();
      await app.change(await app.find('Natação'), '2035-03-07', 'following', { title: 'Ioga' });
      await configureAlerts();
      const yoga = (await app.find('Ioga')).id;
      expect(android(), place).toEqual({ snoozed: [yoga], dismissed: yoga, next: '2035-03-09 09:30' });
    }
    await app.settled();
    vi.useRealTimers();
  }
});

it.each(['life', 'google'])('desfaz a mudança de uma série com a soneca e a dispensa, antes de ela ir ao Google (%s)', async place => {
  const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
  // Another time loses today's snooze, the new part takes it along and the series on other days lets go of it.
  // The last ones are dragged by two hours.
  const changes: [RecurringScope, (Partial<Entry> | number)?][] = [['this', { startTime: '15:00', endTime: '16:00' }], ['following', { title: 'Natação' }],
    ['all', { startDay: '2035-03-08', endDay: '2035-03-08' }], ['following'], ['all', 120], ['this', 120], ['following', 120]];
  for (const [scope, edit] of changes) {
    if (place === 'google' && !edit) continue;
    const what = `${place} ${scope} ${JSON.stringify(edit)}`;
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    // A day kept apart before it, which the series carries along.
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const treino = await app.find('Treino');
    const android = androidAt('2035-03-07', treino.id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    const [before, rings, sent] = [await app.entries(), android(), google.writes().length];
    const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
    const occurrence = recurringOccurrence(treino, '2035-03-07')!;
    if (typeof edit === 'number') await app.screen.moveTime({ entry: treino, day: '2035-03-07' }, edit * 60_000, scope, undefined, true, app.edits.moveSeries);
    else await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope,
      ...(edit ? { edited: { ...occurrenceDraft(treino, occurrence), ...edit }, keepImportedRepeat: true, ...(scope === 'all' ? {} : { newId: 'nova' }) } : {}) }, treino);
    await configureAlerts();
    expect(await app.entries(), what).not.toEqual(before);
    // A sync meanwhile sends nothing. The one that brings a divided series again leaves its days apart out of the part that ends.
    if (place === 'google' && scope === 'following') google.put(me, { ...google.event(me, 'treino')! });
    await app.sync.syncGoogleCalendars();
    await app.said().undo!();
    await configureAlerts();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const byId = (entries: Entry[]) => [...entries].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(await app.entries()), what).toEqual(byId(before));
    expect(android(), what).toEqual(rings);
    expect(google.writes(), what).toHaveLength(sent);
    vi.useRealTimers();
  }
});

it('diz que a mudança da série já foi ao Google em vez de desfazer, e a série do Life que ia para lá volta inteira', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const change = async (day: string, edit?: Partial<Entry>) => {
    const treino = await app.find('Treino');
    const occurrence = recurringOccurrence(treino, day)!;
    await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope: 'following', keepImportedRepeat: true,
      ...(edit ? { edited: { ...occurrenceDraft(treino, occurrence), ...edit }, newId: day } : {}) }, treino);
  };
  await change('2035-03-08', { title: 'Natação' });
  const { undo } = app.said();
  // Out of the app, what waited goes.
  expect(app.sync.releaseSending()).toBe(true);
  await app.sync.sendQueuedGoogleCreation();
  const there = ['05 10:00 Treino', '06 10:00 Treino', '07 10:00 Treino', '08 10:00 Natação', '09 10:00 Natação'].map(line => `2035-03-${line}`);
  await undo!();
  expect(app.said()).toEqual({ text: 'Já saiu para o Google Agenda e não volta por aqui.' });
  await endsWith(app, google, there);
  // Deleted there right away, with nothing to undo.
  await change('2035-03-07');
  expect(app.said()).toEqual({ text: 'Excluído também no Google Agenda. Isso não volta.' });
  await endsWith(app, google, there.filter(line => !line.startsWith('2035-03-07')));
  // A notice nobody let go of does not keep the change in the phone.
  await change('2035-03-06', { title: 'Corrida' });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  await app.sync.syncGoogleCalendars();
  now.mockRestore();
  expect(google.shows(me, '2035-03-01', '2035-04-01')).toContain('2035-03-06 10:00 Corrida');

  await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
  await app.screen.save({ ...app.model.freshEntry('ioga', 'casa', '2035-04-02'), title: 'Ioga', startTime: '10:00', endTime: '11:00', zone, frequency: 'weekly' });
  await app.change(await app.find('Ioga'), '2035-04-09', 'this', { title: 'Alongamento' });
  const [before, sent] = [await app.entries(), google.writes().length];
  const ioga = await app.find('Ioga');
  const edited = { ...ioga, calendarId: app.calendars.find(item => item.googleSource === me)!.id };
  await app.edits.publish(edited, false, false, undefined, false, { series: ioga, original: ioga, scope: 'all', edited });
  expect((await app.find('Ioga')).googlePending).toBeTruthy();
  await app.said().undo!();
  await app.settled();
  expect(await app.entries()).toEqual(expect.arrayContaining(before));
  expect([(await app.entries()).length, google.writes().length]).toEqual([before.length, sent]);
});

it('o Desfazer da série dividida não traz de volta o dia que foi excluído no Google enquanto isso', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const treino = await app.find('Treino');
  const occurrence = recurringOccurrence(treino, '2035-03-08')!;
  await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope: 'following', keepImportedRepeat: true, newId: 'nova',
    edited: { ...occurrenceDraft(treino, occurrence), title: 'Natação' } }, treino);
  google.put(me, { id: 'treino_20350306T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-06', '10:00'), status: 'cancelled' });
  await app.sync.syncGoogleCalendars();
  await app.said().undo!();
  await endsWith(app, google, ['05', '07', '08', '09'].map(day => `2035-03-${day} 10:00 Treino`));
});

it('volta a ler o Google assim que ele aceita a conta de novo, sem repetir o acesso que ele cancelou antes da hora', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  google.put(me, single('2035-03-06', 'Consulta'));
  const problem = async () => (await app.storage.listGoogleAccounts())[0]!.problem;
  google.fail({ status: 401, reason: 'authError' }, () => phone.tokens === 1);
  await app.sync.syncGoogleCalendars();
  expect(await problem()).toBe('Autorize novamente esta conta do Google no Life.');
  await app.sync.syncGoogleCalendars();
  expect(await problem()).toBeNull();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-06 10:00 Consulta']);
});

it('só tira do celular a agenda que sumiu da lista do Google por mais de uma hora, e nunca por um "não existe" passageiro', async () => {
  const team = 'equipe@exemplo.com';
  const google = new FakeGoogle({ id: me }, { id: team });
  google.put(team, single('2035-03-06', 'Plantão'));
  const app = await life(google);
  const shift = await app.find('Plantão');
  await app.screen.save({ ...app.model.changeEntryAlert(shift, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })], status: 'done' }, shift);
  await app.settled();
  const kept = await app.find('Plantão');
  const syncAt = async (minutes: number) => {
    vi.setSystemTime(new Date(+start + minutes * 60_000));
    await app.sync.syncGoogleCalendars();
    return app.find('Plantão');
  };
  const start = new Date();
  vi.useFakeTimers({ toFake: ['Date'] });
  const found = google.fail({ status: 404, reason: 'notFound' }, item => item.path === `/calendars/${team}/events`);
  for (const minutes of [0, 2, 90]) expect(await syncAt(minutes)).toEqual(kept);
  found();
  const listed = (yes: boolean) => { google.calendar(team).accounts = yes ? undefined : []; };
  listed(false);
  for (const minutes of [100, 102]) expect(await syncAt(minutes)).toEqual(kept);
  // Back in the list, what was missing before no longer counts.
  listed(true);
  await syncAt(104);
  listed(false);
  for (const minutes of [170, 229]) expect(await syncAt(minutes)).toEqual(kept);
  expect(await syncAt(231)).toBeUndefined();
  expect((await app.storage.loadOverview()).calendars.map(item => item.googleSource)).toEqual([me]);
});

it('espera a agenda de destino voltar para a lista do Google antes de decidir onde ficou o evento que mudava para ela', async () => {
  const team = 'equipe@exemplo.com';
  const google = new FakeGoogle({ id: me }, { id: team });
  google.put(me, single('2035-03-06', 'Plantão'));
  const app = await life(google);
  const shift = await app.find('Plantão');
  await app.screen.save({ ...app.model.changeEntryAlert(shift, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, shift);
  await app.settled();
  // It moved, but neither the answer nor the check after it reached the phone.
  const online = google.fail('lost', item => item.path.includes('/events/plantão'));
  await expect(app.screen.moveCalendar(shift.id, app.calendars.find(item => item.googleSource === team)!.id)).rejects.toThrow('não confirmou');
  google.calendar(team).accounts = [];
  await app.settled();
  online();
  google.calendar(team).accounts = undefined;
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-06 10:00 Plantão']);
  expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-06 09:30']);
});

it('"este e os seguintes" leva para a parte nova os acompanhantes, o que outros apps guardam no evento e o tipo especial', async () => {
  const google = new FakeGoogle({ id: me });
  const kept = {
    attendees: [guests[0]!, { ...guests[1]!, additionalGuests: 2 }], source: { url: 'https://exemplo.com/pedido/1', title: 'Pedido 1' },
    conferenceData: { conferenceId: 'abc', conferenceSolution: { key: { type: 'addOn' }, name: 'Chamada' }, entryPoints: [{ entryPointType: 'video', uri: 'https://chamada.exemplo.com/abc', passcode: '123' }] },
  };
  const others = { private: { agendador: 'visita-7' }, shared: { projeto: 'horta' } };
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO', 'Visita'), ...kept, extendedProperties: { ...others, private: { ...others.private, lifeCreation: 'visita' } } });
  const focus = { eventType: 'focusTime', focusTimeProperties: { autoDeclineMode: 'declineOnlyNewConflictingInvitations', chatStatus: 'doNotDisturb' } };
  // The Life shows no link for a call only by phone, and Google has no focus time for a whole day.
  const byPhone = { conferenceData: { conferenceSolution: { key: { type: 'addOn' } }, entryPoints: [{ entryPointType: 'phone', uri: 'tel:+550000000000' }] } };
  google.put(me, { ...series('2035-03-06', 'FREQ=WEEKLY;BYDAY=TU', 'Foco'), ...focus, ...byPhone });
  google.put(me, { ...series('2035-04-04', 'FREQ=WEEKLY;BYDAY=WE', 'Escrita'), ...focus });
  const app = await life(google);
  // Google only gives what is asked for.
  const { fields } = google.requests.find(item => item.path.endsWith('/events'))!.query;
  for (const name of [/additionalGuests/, /extendedProperties(?!\()/, /focusTimeProperties/, /source/]) expect(fields).toMatch(name);
  const online = google.fail('offline', written);
  for (const [title, day, edit] of [['Visita', '2035-03-12'], ['Foco', '2035-03-13'], ['Escrita', '2035-04-11', { allDay: true }]] as const) {
    await app.change(await app.find(title), day, 'following', { startTime: '15:00', endTime: '16:00', ...edit });
  }
  await app.settled();
  // Its call goes along as it is: no link is being asked for.
  expect((await app.entries()).flatMap(entry => entry.googlePending ? [entry.googleMeetStatus] : [])).toEqual([undefined, undefined, undefined]);
  online();
  google.requests.length = 0;
  await app.sync.syncGoogleCalendars();
  const [visit, focused, whole] = ['Visita', 'Foco', 'Escrita'].map(title => google.writes().filter(sent('POST')).map(item => item.body as { id: string; summary: string }).find(item => item.summary === title));
  expect(google.event(me, visit!.id)).toMatchObject({ ...kept, attendees: [{ email: me }, { email: 'colega@exemplo.com', additionalGuests: 2 }], extendedProperties: { ...others, private: { agendador: 'visita-7', lifeCreation: visit!.id } } });
  expect(google.event(me, focused!.id)).toMatchObject({ ...focus, ...byPhone });
  expect([google.event(me, whole!.id)!.start, google.event(me, whole!.id)!.eventType]).toEqual([{ date: '2035-04-11' }, undefined]);
  expect(await app.shows('2035-03-01', '2035-03-15')).toEqual(['2035-03-05 10:00 Visita', '2035-03-06 10:00 Foco', '2035-03-12 15:00 Visita', '2035-03-13 15:00 Foco']);
});

it('diz na Agenda o que ainda não chegou ao Google, também de uma mudança ou de um fim de série, e o que ele recusou', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  google.put(me, { ...single('2035-03-19', 'Praia'), id: 'treino_20350319T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-19', '10:00') });
  google.put(me, series('2035-03-06', 'FREQ=WEEKLY;BYDAY=TU', 'Aula'));
  google.put(me, single('2035-03-07', 'Consulta'));
  const app = await life(google);
  const labels = async () => Object.fromEntries((await app.entries()).map(entry => [entry.title, sendingLabel(entry)]));
  const nothing = { Treino: undefined, Aula: undefined, Consulta: undefined };
  expect(await labels()).toEqual({ ...nothing, Praia: undefined });
  // The series ended in Google, but the occurrence changed apart is still there.
  const halfway = google.fail('offline', sent('DELETE'));
  await app.change(await app.find('Treino'), '2035-03-12', 'following');
  halfway();
  const offline = google.fail('offline', written);
  await app.change(await app.find('Aula'), '2035-03-13', 'following', { title: 'Aula nova' });
  const visit = await app.find('Consulta');
  await app.screen.save({ ...visit, title: 'Retorno' }, visit);
  await app.settled();
  expect(await labels()).toEqual({ Treino: 'Envio pendente', Aula: 'Envio pendente', 'Aula nova': 'Envio pendente', Retorno: 'Envio pendente' });
  offline();
  const refusing = google.fail({ status: 400, reason: 'invalid' }, item => written(item) && !item.path.includes('/treino'));
  await app.sync.syncGoogleCalendars();
  expect(await labels()).toEqual({ Treino: undefined, Aula: 'Envio pendente', 'Aula nova': 'Envio recusado', Retorno: 'Envio recusado' });
  refusing();
  for (const title of ['Aula nova', 'Retorno']) await app.screen.cancelPublish((await app.find(title)).id);
  await app.sync.syncGoogleCalendars();
  expect(await labels()).toEqual(nothing);
});

it('mostra limpa a descrição formatada do Google, e só a reescreve lá quando ela muda', async () => {
  const google = new FakeGoogle({ id: me });
  const formatted = 'Levar:<br><ul><li><b>Rede</b></li><li><a href="https://exemplo.com/mapa">mapa</a></li></ul>';
  const clean = 'Levar:\n• Rede\n• mapa (https://exemplo.com/mapa)';
  const common = 'R&D: se a < b, avisar <equipe@exemplo.com>';
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), description: formatted });
  google.put(me, { ...single('2035-03-06', 'Consulta'), description: common });
  const app = await life(google);
  const text = async (title: string) => google.event(me, (await app.find(title)).googleEventId!)!.description;
  const visit = await app.find('Consulta');
  expect([(await app.find('Treino')).description, visit.description]).toEqual([clean, common]);

  // Another field, and a split, leave the formatting as it is.
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Praia' });
  await app.settled();
  expect(google.writes().at(-1)!.body).toEqual({ summary: 'Praia' });
  await app.change(await app.find('Praia'), '2035-03-19', 'following', { title: 'Praia nova' });
  await app.settled();
  expect([await text('Praia'), await text('Praia nova'), await text('Consulta')]).toEqual([formatted, formatted, common]);

  // Undoing a change gives the formatting back, on its way or already in Google.
  for (const sentFirst of [false, true]) {
    const before = await app.find('Praia nova');
    const edited = { ...before, description: `${clean}\nÁgua` };
    const online = sentFirst ? () => undefined : google.fail('offline', written);
    await app.screen.save(edited, before);
    await app.settled();
    expect(await text('Praia nova')).toBe(sentFirst ? edited.description : formatted);
    await app.screen.undoEdit(before, edited);
    online();
    await app.sync.syncGoogleCalendars();
    expect(await text('Praia nova')).toBe(formatted);
    expect((await app.find('Praia nova')).description).toBe(clean);
  }
});

it('desfaz a edição que tirou a videochamada, e só ela não volta se o Google já a tirou', async () => {
  for (const arrived of [true, false]) {
    const google = new FakeGoogle({ id: me });
    const link = 'https://meet.google.com/abc-defg-hij';
    google.put(me, { ...single('2035-03-06', 'Conversa'), location: 'Sala 1', conferenceData: { conferenceSolution: { key: { type: 'hangoutsMeet' } }, entryPoints: [{ entryPointType: 'video', uri: link }] } });
    const app = await life(google);
    const before = await app.find('Conversa');
    expect(before.meeting).toBe(link);
    const edited = { ...before, title: 'Conversa rápida', location: '', meeting: '' };
    const online = arrived ? () => undefined : google.fail('offline', written);
    await app.screen.save(edited, before);
    await app.settled();
    expect(await app.screen.undoEdit(before, edited)).toBe(arrived);
    const back = { title: 'Conversa', location: 'Sala 1', meeting: arrived ? '' : link };
    expect(await app.find('Conversa')).toMatchObject(back);
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(await app.find('Conversa')).toMatchObject(back);
    expect(google.event(me, 'conversa')).toMatchObject({ summary: 'Conversa', location: 'Sala 1' });
  }
});

it('desfazer antes do envio uma mudança de dia não cala o toque de outro dia, dispensado quando a série ou um dia dela estava ali', async () => {
  for (const scope of ['following', 'all', 'this'] as const) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Treino'), mode: 'alarm', alarmOffset: 30 }, await app.find('Treino'));
    google.fail('offline');
    // The 7th goes to the 9th, whose ring is then dismissed; taken back, the ring of the 9th is its own again.
    await app.change(await app.find('Treino'), '2035-03-07', scope, { title: 'Natação', startDay: '2035-03-09', endDay: '2035-03-09' });
    const { id } = await app.find('Natação');
    // The plan with the change has already gone when the ring is dismissed.
    (await import('../core/shared/takenOver')).takeMovedSeries();
    const android = androidAt('2035-03-08', id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (scope !== 'this') expect(android().next, scope).toBe('2035-03-10 09:30');
    await app.settled();
    await app.screen.cancelPublish(id);
    await configureAlerts();
    expect(android().next, scope).toBe('2035-03-09 09:30');
    await app.settled();
    vi.useRealTimers();
  }
});

it('"este e os seguintes" mudando só o fim da repetição mantém fora o dia excluído da série do Google; uma repetição nova recomeça', async () => {
  const shown = (days: string[], title: string) => days.map(day => `2035-03-${day} 10:00 ${title}`);
  for (const [edit, days] of [
    [{ until: '2035-03-26' }, ['12', '26']],
    // The whole of what is left goes to Tuesdays, and the day out of it too.
    [{ until: '2035-03-27', startDay: '2035-03-13', endDay: '2035-03-13' }, ['13', '27']],
    [{ until: '2035-03-21', weekdays: [1, 3] }, ['12', '14', '19', '21']],
  ] as [Partial<Entry>, string[]][]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-19', 'this');
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-12', 'following', { frequency: 'weekly', title: 'Natação', ...edit });
    const expected = [...shown(['05'], 'Treino'), ...shown(days, 'Natação')];
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
    await endsWith(app, google, expected);
  }
});

it('trocar duas vezes a repetição da primeira parte de uma série dividida, pela lista pronta, não passa por cima da seguinte', async () => {
  const { readyRepeats, seriesLimit } = await import('../core/editor/repeatSummary');
  for (const sent of [true, false]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'));
    const app = await life(google);
    const online = sent ? () => undefined : google.fail('offline');
    const next = async () => { await app.settled(); if (sent) await app.sync.syncGoogleCalendars(); };
    await app.change(await app.find('Treino'), '2035-03-19', 'following', { title: 'Natação' });
    await next();
    for (const id of ['daily', 'weekly', 'workdays']) {
      const first = await app.find('Treino');
      const limit = first.icalSeries ? seriesLimit(first) : first;
      await app.change(first, '2035-03-05', 'all', readyRepeats('2035-03-05', limit).find(item => item.id === id)!.values);
      await next();
    }
    online();
    await endsWith(app, google, [...['05', '06', '07', '08', '09', '12', '13', '14', '15', '16'].map(day => `2035-03-${day} 10:00 Treino`),
      '2035-03-19 10:00 Natação', '2035-03-26 10:00 Natação']);
  }
});

it('um dia mudado numa repetição que o Google nem chegou a ter vai como evento próprio quando a repetição muda de novo, com ou sem a série mudar de hora, ou é desfeita', async () => {
  for (const [undone, time] of [[false, '10:00'], [false, '12:00'], [true, '10:00']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'), attendees: guests });
    const app = await life(google);
    const online = google.fail('offline');
    await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'daily', until: '2035-03-19' });
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Praia', startTime: '15:00', endTime: '16:00' });
    if (undone) await app.screen.cancelPublish((await app.find('Treino')).id);
    else await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'weekly', weekdays: [1], until: '2035-03-19' });
    if (time !== '10:00') await app.change(await app.find('Treino'), '2035-03-05', 'all', { startTime: time, endTime: '13:00' });
    await app.settled();
    online();
    await endsWith(app, google, [`2035-03-05 ${time} Treino`, '2035-03-08 15:00 Praia', `2035-03-12 ${time} Treino`, `2035-03-19 ${time} Treino`]);
    expect((await app.find('Praia')).googleDetails?.attendees?.map(({ email }) => email)).toEqual(guests.map(({ email }) => email));
    expect(google.emails).toEqual([]);
  }
});

it('um dia mudado sem internet não some quando a repetição nova o deixa de fora e ainda começa em outro dia', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'));
  const app = await life(google);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Praia' });
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'weekly', weekdays: [3], until: '2035-03-21' });
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-07 10:00 Treino', '2035-03-12 10:00 Praia', '2035-03-14 10:00 Treino', '2035-03-21 10:00 Treino']);
});

it('a parte nova de uma série que o organizador dividiu no Google chega com o despertador da série de antes, só quando o vínculo é seguro', async () => {
  const meeting = (day: string, rule: string, time: string, id: string) => ({ ...series(day, rule, 'Time'), start: at(day, time), end: at(day, '18:00'), id });
  const arrives = async (time: string, id: string, ends = ';UNTIL=20350309T025959Z') => {
    const google = new FakeGoogle({ id: me });
    google.put(me, meeting('2035-03-05', 'FREQ=DAILY;COUNT=20', '10:00', 'time'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Time'), mode: 'alarm', alarmOffset: 30, ringMinutes: 7, includeInTimeline: true }, await app.find('Time'));
    google.put(me, meeting('2035-03-05', `FREQ=DAILY${ends}`, '10:00', 'time'));
    google.put(me, meeting('2035-03-09', 'FREQ=DAILY;COUNT=5', time, id));
    google.put(me, { ...meeting('2035-03-10', '', '16:00', `${id}_20350310T${time === '10:00' ? '13' : '17'}0000Z`), recurrence: undefined, recurringEventId: id, originalStartTime: at('2035-03-10', time) });
    await app.sync.syncGoogleCalendars();
    const { id: entryId, includeInTimeline, ringMinutes } = (await app.entries()).find(entry => entry.googleEventId === id)!;
    return { next: await app.alarms('2035-03-09T00:00'), kept: [includeInTimeline, ringMinutes],
      tookOver: (await import('../core/shared/takenOver')).tookOver(entryId, (await app.entries()).find(entry => entry.googleEventId === 'time')!.id) };
  };
  const divided = 'time_R20350309T130000';
  const same = await arrives('10:00', divided);
  expect(same).toMatchObject({ kept: [true, 7], tookOver: true });
  // The day changed on its own in the new part rings too.
  expect(same.next.slice(0, 3)).toEqual(['2035-03-09 09:30', '2035-03-10 15:30', '2035-03-11 09:30']);
  const later = await arrives('14:00', divided);
  expect(later).toMatchObject({ kept: [true, 7], tookOver: false });
  expect(later.next[0]).toBe('2035-03-09 13:30');
  // Another event, or a series that did not end there.
  expect((await arrives('10:00', 'outra')).next).toEqual([]);
  expect((await arrives('14:00', divided, ';COUNT=20')).next.every(ring => ring.endsWith('09:30'))).toBe(true);
});

it('antes de mover a série inteira do Google, conta os dias mudados ou excluídos à parte que voltariam ao padrão, e só então', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=10'));
  const app = await life(google);
  const asks = async (minutes: number, scope: RecurringScope = 'all', day = '2035-03-06') => {
    const entry = await app.find('Treino');
    return app.screen.moveTime({ entry, day }, minutes * 60_000, scope);
  };
  const before = ['2035-03-07 10:00 Prova', '2035-03-08 10:00 Treino'];
  await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Prova' });
  await app.change(await app.find('Treino'), '2035-03-09', 'this');
  await app.settled();
  await app.sync.syncGoogleCalendars();
  expect([await asks(60), await asks(1440), await asks(60, 'following', '2035-03-05')]).toEqual([2, 2, 2]);
  expect((await app.shows('2035-03-07', '2035-03-10'))).toEqual(before);
  // Another repetition or name takes nothing back, and neither does a part of the series.
  const { daysStartingOver } = app.storage;
  const entry = await app.find('Treino');
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', edited: { ...entry, title: 'Corrida' } })).toBe(0);
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', keepImportedRepeat: false,
    edited: { ...entry, frequency: 'weekly', weekdays: [1, 2, 3], until: '' } })).toBe(0);
  // Without a repetition there are no others to be like.
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', keepImportedRepeat: false,
    edited: { ...entry, frequency: 'none', startDay: '2035-03-06', endDay: '2035-03-06' } })).toBe(0);
  expect(await asks(60, 'following', '2035-03-12')).toBeUndefined();
  await app.settled();
  // Once moved there is nothing left to lose, and a series without days of its own never asks.
  await app.screen.moveTime({ entry: await app.find('Treino'), day: '2035-03-06' }, 3_600_000, 'all', undefined, true);
  await app.settled();
  expect(await asks(60)).toBeUndefined();
});

it('pergunta do valor só da decoração que o Google diz que foi excluída, e nunca da que sumiu por outro motivo', async () => {
  const google = new FakeGoogle({ id: me }, { id: 'domo' }, { id: 'outra' });
  const decoration = (code: string, id = code.toLowerCase()) => ({ ...single('2035-03-05', `Decoração ${code}`), id, description: `Decoração de R$100\nDecoração do Código Airbnb: ${code}` });
  for (const code of ['HMFORA', 'HMMUDOU', 'HMLISTA', 'HMLIFE', 'HMREFEITA']) google.put('domo', decoration(code));
  google.put('domo', { ...decoration('HMSERIE'), recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] });
  const app = await life(google);
  const asked = async () => (await app.storage.loadDecorationRemovals()).map(item => [item.code, item.title, item.day]);
  const gone = (id: string) => google.put('domo', { id, status: 'cancelled' });
  // Deleted, but Google does not answer whether it was: only the next sync asks.
  gone('hmfora');
  const back = google.fail('offline', ({ path }) => path.endsWith('/events/hmfora'));
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração HMFORA'), await asked()]).toEqual([undefined, []]);
  back();
  // Taken to another agenda, made again with another event, deleted in the Life, or a series: nobody is asked.
  for (const id of ['hmmudou', 'hmrefeita', 'hmserie']) gone(id);
  google.put('outra', { ...decoration('HMMUDOU'), iCalUID: 'outro@google.com' });
  google.put('domo', decoration('HMREFEITA', 'nova'));
  await app.screen.remove(await app.find('Decoração HMLIFE'), undefined, undefined);
  // A whole reading that comes without an event that is still there.
  google.expireCursors();
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const response = await google.fetch(input, init);
    if (!response.ok || !String(input).includes('/calendars/domo/events?')) return response;
    const body = await response.json() as { items: { id: string }[] };
    return Response.json({ ...body, items: body.items.filter(({ id }) => id !== 'hmlista') });
  });
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração HMLISTA'), await asked()]).toEqual([undefined, [['HMFORA', 'Decoração HMFORA', '2035-03-05']]]);
  // It waits for his answer, and comes back if he undoes it.
  await app.sync.syncGoogleCalendars();
  const [removal] = await app.storage.loadDecorationRemovals();
  const undo = await app.screen.settleDecoration(removal!, true);
  expect(await asked()).toEqual([]);
  await undo();
  expect(await asked()).toHaveLength(1);
});

it('não pergunta do valor da decoração quando a agenda some da conta ou a conta é desconectada', async () => {
  const google = new FakeGoogle({ id: me }, { id: 'domo' });
  google.put('domo', { ...single('2035-03-05', 'Decoração'), description: 'Decoração do Código Airbnb: HMANA' });
  const app = await life(google);
  google.calendar('domo').accounts = [];
  await app.sync.syncGoogleCalendars();
  vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60_000, toFake: ['Date'] });
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração'), await app.storage.loadDecorationRemovals()]).toEqual([undefined, []]);
  google.calendar('domo').accounts = undefined;
  await app.sync.syncGoogleCalendars();
  await app.sync.disconnectGoogle(me);
  await app.sync.syncGoogleCalendars();
  expect([(await app.find('Decoração')).title, await app.storage.loadDecorationRemovals(), await app.storage.listDecorationRemovals()]).toEqual(['Decoração', [], []]);
});

it('não pergunta do valor da decoração levada para outra agenda antes de conseguir ler todas as que podem tê-la', async () => {
  const other = 'outra@exemplo.com';
  for (const [accounts, unread] of [[[me], '/calendars/outra/events'], [[me, other], '/users/me/calendarList']] as const) {
    const google = new FakeGoogle({ id: 'domo', accounts: [me] }, { id: 'outra', accounts: [accounts.at(-1)!] });
    const decoration = { ...single('2035-03-05', 'Decoração'), description: 'Decoração do Código Airbnb: HMANA' };
    google.put('domo', decoration);
    const app = await life(google, [...accounts]);
    google.put('domo', { id: decoration.id, status: 'cancelled' });
    google.put('outra', { ...decoration, iCalUID: 'outro@google.com' });
    const back = google.fail('offline', ({ path, account }) => path.includes(unread) && account === accounts.at(-1));
    await app.sync.syncGoogleCalendars();
    expect([await app.find('Decoração'), await app.storage.loadDecorationRemovals()]).toEqual([undefined, []]);
    back();
    await app.sync.syncGoogleCalendars();
    expect([(await app.find('Decoração')).title, await app.storage.loadDecorationRemovals()]).toEqual(['Decoração', []]);
  }
});
