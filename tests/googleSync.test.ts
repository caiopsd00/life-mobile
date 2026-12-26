import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { freshEntry } from '../core/model';
import { googleCreateBody } from '../core/googleCalendar/create';
import { projectGoogleCalendar } from '../core/googleCalendar/projection';
import { syncGoogleCalendars } from '../core/googleCalendar/sync';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), listGoogleAccounts: vi.fn(), listGoogleSources: vi.fn(),
  listGoogleCalendars: vi.fn(), listGoogleChanges: vi.fn(),
  readGoogleEvents: vi.fn(), saveGoogleSource: vi.fn(), retireGoogleSource: vi.fn(),
  advanceGoogleSource: vi.fn(), noteGoogleSync: vi.fn(), listGoogleCreationLinks: vi.fn(),
  setGoogleWriteDestination: vi.fn(), listGoogleCreateJobs: vi.fn(),
  authorizeCreate: vi.fn(), createGoogleEvent: vi.fn(), startGoogleCreation: vi.fn(), completeGoogleCreation: vi.fn(), noteGoogleCreationProblem: vi.fn(),
  listGooglePushJobs: vi.fn(), patchGoogleEvent: vi.fn(), completeGooglePush: vi.fn(), noteGooglePushProblem: vi.fn(), refusedByGoogle: vi.fn(),
  listGoogleMoves: vi.fn(), noteGoogleSourceMissing: vi.fn(),
}));

vi.mock('expo', () => ({ requireOptionalNativeModule: () => ({ authorize: mocks.authorize, authorizeCreate: mocks.authorizeCreate }) }));
vi.mock('../core/storage', () => ({
  listGoogleAccounts: mocks.listGoogleAccounts, listGoogleSources: mocks.listGoogleSources,
  readGoogleEvents: mocks.readGoogleEvents, readGoogleEventFamilies: mocks.readGoogleEvents, saveGoogleSource: mocks.saveGoogleSource,
  retireGoogleSource: mocks.retireGoogleSource, advanceGoogleSource: mocks.advanceGoogleSource, noteGoogleSync: mocks.noteGoogleSync,
  listGoogleCreationLinks: mocks.listGoogleCreationLinks, setGoogleWriteDestination: mocks.setGoogleWriteDestination,
  listGoogleCreateJobs: mocks.listGoogleCreateJobs,
  startGoogleCreation: mocks.startGoogleCreation, completeGoogleCreation: mocks.completeGoogleCreation, noteGoogleCreationProblem: mocks.noteGoogleCreationProblem,
  releaseLostOccurrences: async () => undefined, listDecorationRemovals: async () => [], listGooglePushJobs: mocks.listGooglePushJobs, completeGooglePush: mocks.completeGooglePush, noteGooglePushProblem: mocks.noteGooglePushProblem,
  refusedByGoogle: mocks.refusedByGoogle, listGoogleMoves: mocks.listGoogleMoves,
  noteGoogleSourceMissing: mocks.noteGoogleSourceMissing,
}));
vi.mock('../core/googleCalendar/api', async importOriginal => ({
  ...await importOriginal<typeof import('../core/googleCalendar/api')>(),
  listGoogleCalendars: mocks.listGoogleCalendars, listGoogleChanges: mocks.listGoogleChanges,
  createGoogleEvent: mocks.createGoogleEvent, patchGoogleEvent: mocks.patchGoogleEvent,
}));

const first = 'first@example.com';
const second = 'second@example.com';
const source = { id: 'shared@example.com', email: first, rank: 1, token: 'first-cursor' };

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.stubEnv('EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN', 'corp.example.com');
  vi.stubEnv('EXPO_PUBLIC_LIFE_WORKSPACE_LABEL', 'Empresa de teste');
  vi.resetAllMocks();
  mocks.authorize.mockImplementation(async (email: string) => ({ email, accessToken: `fixture:${email}` }));
  mocks.listGoogleSources.mockResolvedValue([source]);
  mocks.listGoogleCreationLinks.mockResolvedValue([]);
  mocks.listGoogleCreateJobs.mockResolvedValue([]);
  mocks.listGooglePushJobs.mockResolvedValue([]);
  mocks.listGoogleMoves.mockResolvedValue([]);
  mocks.listGoogleChanges.mockResolvedValue({ items: [], full: true, nextSyncToken: 'second-cursor' });
});

it('syncs a shared calendar once using the account with the strongest permission and a fresh cursor', async () => {
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first }, { email: second }]);
  mocks.listGoogleCalendars.mockResolvedValueOnce({ items: [{ id: source.id, accessRole: 'reader' }] })
    .mockResolvedValueOnce({ items: [{ id: source.id, accessRole: 'owner' }] });

  await expect(syncGoogleCalendars()).resolves.toEqual({ accounts: 2, changed: true, problems: 0 });
  expect(mocks.authorize.mock.calls).toEqual([[first, false], [second, false]]);
  expect(mocks.listGoogleChanges.mock.calls).toEqual([[`fixture:${second}`, source.id, undefined]]);
  expect(mocks.saveGoogleSource).toHaveBeenCalledWith({ id: source.id, email: second, rank: 4, token: 'second-cursor', defaults: [] },
    expect.objectContaining({ googleSource: source.id }), { entries: [], events: [], removedEvents: undefined });
});

it('reprojeta só a família alterada e remove a exceção cancelada', async () => {
  const calendar = { id: source.id, accessRole: 'reader' };
  const master = { id: 'series', iCalUID: 'series-uid', start: { date: '2027-01-01' }, end: { date: '2027-01-02' },
    recurrence: ['RRULE:FREQ=WEEKLY'] };
  const moved = { id: 'exception', recurringEventId: master.id, originalStartTime: { date: '2027-01-08' },
    start: { date: '2027-01-09' }, end: { date: '2027-01-10' } };
  const other = { id: 'other', start: { date: '2027-02-01' }, end: { date: '2027-02-02' } };
  const before = [master, moved, other];
  const previous = projectGoogleCalendar(calendar, before);
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [calendar] });
  mocks.readGoogleEvents.mockResolvedValue(before);
  mocks.listGoogleChanges.mockResolvedValue({
    items: [{ id: 'exception', status: 'cancelled' }], full: false, nextSyncToken: 'after-cancellation',
  });

  await expect(syncGoogleCalendars()).resolves.toMatchObject({ changed: true, problems: 0 });
  const snapshot = mocks.saveGoogleSource.mock.calls[0][2];
  expect(snapshot.entries.map((entry: { googleEventId: string }) => entry.googleEventId)).toEqual(['series']);
  expect(snapshot.removedEntryIds).toEqual(previous.entries
    .filter(entry => entry.googleEventId !== 'other').map(entry => entry.id));
  expect(snapshot.removedEvents).toEqual([]);
  expect(snapshot.events).toEqual([{
    id: 'exception', status: 'cancelled', recurringEventId: master.id, originalStartTime: moved.originalStartTime,
  }]);
});

const workAccount = 'work@corp.example.com';
const away = googleCreateBody({ ...freshEntry('away', 'local', '2028-04-05'), title: 'Fora', kind: 'away', allDay: true });
const job = { entryId: 'away', sourceId: workAccount, remoteId: away.id, body: away, attempted: 0 };

it('identifica a agenda principal mesmo sem eventos novos e grava usando a conta Empresa de teste autorizada', async () => {
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first, canCreate: 1 }, { email: workAccount, canCreate: 1 }]);
  mocks.listGoogleSources.mockResolvedValue([{ id: workAccount, email: first, rank: 4, token: 'cursor', writeEmail: first }]);
  mocks.listGoogleCalendars.mockResolvedValueOnce({ items: [{ id: workAccount, accessRole: 'owner' }] })
    .mockResolvedValueOnce({ items: [{ id: workAccount, accessRole: 'owner', primary: true }] });
  mocks.listGoogleChanges.mockResolvedValue({ items: [], full: false, nextSyncToken: 'next' });
  mocks.listGoogleCreateJobs.mockResolvedValue([job]);
  mocks.authorizeCreate.mockResolvedValue({ email: workAccount, accessToken: 'workAccount-token' });
  mocks.startGoogleCreation.mockResolvedValue(away);
  mocks.createGoogleEvent.mockResolvedValue({ event: away, earlier: false });

  await expect(syncGoogleCalendars()).resolves.toEqual({ accounts: 2, changed: true, problems: 0 });
  expect(mocks.advanceGoogleSource).toHaveBeenCalledWith({ id: workAccount, email: first, rank: 4, token: 'next', primaryEmail: workAccount, defaults: [] });
  expect(mocks.setGoogleWriteDestination).toHaveBeenCalledWith(workAccount, workAccount, false);
  expect(mocks.createGoogleEvent).toHaveBeenCalledWith('workAccount-token', workAccount, away);
  expect(mocks.completeGoogleCreation).toHaveBeenCalledWith(job, away, expect.objectContaining({ kind: 'away' }), false);
});

it('mantém o bloqueio pendente se a única credencial for de alguém com acesso delegado', async () => {
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first, canCreate: 1 }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [{ id: workAccount, accessRole: 'writer' }] });
  mocks.listGoogleCreateJobs.mockResolvedValue([job]);
  mocks.authorizeCreate.mockResolvedValue({ email: first, accessToken: 'delegated-token' });
  await syncGoogleCalendars();
  expect(mocks.noteGoogleCreationProblem).toHaveBeenCalledWith('away', expect.stringContaining('agenda principal'), false);
  expect(mocks.startGoogleCreation).not.toHaveBeenCalled();
  expect(mocks.createGoogleEvent).not.toHaveBeenCalled();
});

it('envia ao Google as notificações e a cor mudadas no Life e só bloqueia o que o Google recusou', async () => {
  const { GoogleCalendarHttpError } = await import('../core/googleCalendar/http');
  const changed = { entryId: 'changed', eventId: 'event-a', body: { reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }, colorId: '11' }, notify: true };
  const refused = { entryId: 'refused', eventId: 'event-b', body: { colorId: null } };
  const later = { entryId: 'later', eventId: 'event-c', body: { colorId: '2' } };
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first, canCreate: 1 }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [{ id: source.id, accessRole: 'owner' }] });
  mocks.listGooglePushJobs.mockResolvedValue([changed, refused, later]);
  mocks.authorizeCreate.mockResolvedValue({ email: first, accessToken: 'write-token' });
  mocks.patchGoogleEvent.mockResolvedValueOnce({ id: 'event-a', colorId: '11' })
    .mockRejectedValueOnce(new GoogleCalendarHttpError(400)).mockRejectedValueOnce(new Error('Sem internet'));

  await expect(syncGoogleCalendars()).resolves.toMatchObject({ changed: true, problems: 1 });
  expect(mocks.patchGoogleEvent.mock.calls).toEqual([
    ['write-token', source.id, 'event-a', changed.body, true], ['write-token', source.id, 'event-b', refused.body, undefined], ['write-token', source.id, 'event-c', later.body, undefined],
  ]);
  expect(mocks.completeGooglePush).toHaveBeenCalledWith(source.id, changed, { id: 'event-a', colorId: '11' });
  expect(mocks.noteGooglePushProblem.mock.calls).toEqual([
    ['refused', expect.stringContaining('recusou'), true, false], ['later', 'Sem internet', false, false],
  ]);
});

it('keeps an offline calendar if the account list cannot be fetched', async () => {
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first }]);
  mocks.listGoogleCalendars.mockRejectedValue(new Error('Sem internet'));

  await expect(syncGoogleCalendars()).resolves.toEqual({ accounts: 1, changed: false, problems: 1 });
  expect(mocks.retireGoogleSource).not.toHaveBeenCalled();
  expect(mocks.saveGoogleSource).not.toHaveBeenCalled();
  expect(mocks.noteGoogleSync).toHaveBeenCalledWith(first, { read: false, problem: 'Sem internet' });
});

it('reprojeta os avisos quando mudam os padrões da agenda sem eventos novos', async () => {
  const defaults = [{ method: 'popup', minutes: 1440 }];
  const event = { id: 'unchanged', start: { date: '2027-01-08' }, end: { date: '2027-01-09' } };
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [{ id: source.id, accessRole: 'reader', defaultReminders: defaults }] });
  mocks.listGoogleChanges.mockResolvedValue({ items: [], full: false, nextSyncToken: 'after-default' });
  mocks.readGoogleEvents.mockResolvedValue([event]);
  await expect(syncGoogleCalendars()).resolves.toMatchObject({ changed: true, problems: 0 });
  expect(mocks.saveGoogleSource).toHaveBeenCalledWith(expect.objectContaining({ defaults }), expect.anything(), {
    entries: [expect.objectContaining({ mode: 'notification', offsets: [1440] })], events: [], removedEvents: [],
  });
});

it('preserva a conta confirmada quando muda o acesso de escrita de uma agenda compartilhada', async () => {
  const body = googleCreateBody({ ...freshEntry('with-guest', 'local', '2028-04-05'), title: 'Teste',
    allDay: true, guests: 'guest@example.com' }, false, true);
  mocks.listGoogleAccounts.mockResolvedValue([{ email: second, canCreate: 1 }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [{ id: source.id, accessRole: 'writer' }] });
  mocks.listGoogleCreateJobs.mockResolvedValue([{ entryId: 'with-guest', sourceId: source.id, remoteId: body.id, body, inviteEmail: first }]);
  mocks.authorizeCreate.mockResolvedValue({ email: second, accessToken: 'other-token' });
  await syncGoogleCalendars();
  expect(mocks.noteGoogleCreationProblem).toHaveBeenCalledWith('with-guest', expect.stringContaining('conta de envio'), false);
  expect(mocks.createGoogleEvent).not.toHaveBeenCalled();
});

it('explica quando o Google não retorna agendas e preserva a cópia offline', async () => {
  mocks.listGoogleAccounts.mockResolvedValue([{ email: first }]);
  mocks.listGoogleCalendars.mockResolvedValue({ items: [] });
  await expect(syncGoogleCalendars()).resolves.toEqual({ accounts: 1, changed: false, problems: 1 });
  expect(mocks.noteGoogleSync).toHaveBeenCalledWith(first, { read: false, problem: expect.stringContaining('não retornou agendas acessíveis') });
  expect(mocks.retireGoogleSource).not.toHaveBeenCalled();
});
