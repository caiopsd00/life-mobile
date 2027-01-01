import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BillsCall, BillsMade } from '../server/life/billsAlarm';
import { billsCall } from '../server/panel';
import { fakePanel } from './support/fakePanel';
import { newPhone } from './support/phoneHere';

vi.mock('expo', async () => (await import('./support/phoneHere')).expo);
vi.mock('react-native', async () => (await import('./support/phoneHere')).reactNative);
vi.mock('expo-secure-store', async () => (await import('./support/phoneHere')).expoSecureStore);
vi.mock('expo-file-system', async () => (await import('./support/phoneHere')).expoFileSystem);
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: async () => undefined }));
vi.mock('expo/fetch', async () => (await import('./support/phoneHere')).expoFetch);
vi.mock('expo-sqlite', async () => (await import('./support/phoneHere')).expoSqlite);
vi.mock('expo-crypto', async () => (await import('./support/phoneHere')).expoCrypto);

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'life-contas-')); newPhone(folder); vi.resetModules(); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('mantém um despertador comum para o próximo aviso das contas, e respeita o que o usuário fez com ele', async () => {
  await import('../src/phone/device');
  const [storage, { followBills }, model] = [await import('../core/storage'), await import('../server/life/billsAlarm'), await import('../core/model')];
  let made: BillsMade = {};
  const call = (day: string, time = '10:00', title = 'Contas que vencem hoje'): BillsCall => ({ id: `contas:${day}`, title, day, time });
  const at = async (now: string, next: BillsCall | null) => { made = await followBills(next, made, DateTime.fromISO(now) as DateTime<true>); return (await entries()).map(entry => `${entry.startDay} ${entry.alarmTime} ${entry.title}`); };
  const entries = async () => (await storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision)).sort((a, b) => a.startDay.localeCompare(b.startDay));
  const first = call('2035-01-29', '10:00', 'Fechar janeiro. Contas do dia 1º ao 10');

  expect(await at('2035-01-20T12:00', first)).toEqual(['2035-01-29 10:00 Fechar janeiro. Contas do dia 1º ao 10']);
  expect((await entries())[0]).toMatchObject({ kind: 'alarm', calendarId: null, frequency: 'none', enabled: true, mode: 'alarm' });
  expect(await at('2035-01-20T12:01', first)).toHaveLength(1);
  // Another time in the panel, or another name once the month is closed.
  expect(await at('2035-01-21T12:00', call('2035-01-29', '08:30', 'Contas do dia 1º ao 10'))).toEqual(['2035-01-29 08:30 Contas do dia 1º ao 10']);
  // It rings, and stays there while it may be in snooze; the next one comes along.
  expect(await at('2035-01-29T08:31', call('2035-02-01', '08:30'))).toEqual(['2035-01-29 08:30 Contas do dia 1º ao 10', '2035-02-01 08:30 Contas que vencem hoje']);
  expect(await at('2035-01-30T08:31', call('2035-02-01', '08:30'))).toEqual(['2035-02-01 08:30 Contas que vencem hoje']);
  // Paid before it rang.
  expect(await at('2035-01-30T12:00', call('2035-02-10'))).toEqual(['2035-02-10 10:00 Contas que vencem hoje']);

  // Taken to another time, it is his: neither the next call nor another name takes it back.
  const [mine] = await entries();
  await storage.saveEntry({ ...mine, alarmTime: '18:00', startTime: '18:00', endTime: '18:00' }, mine);
  expect(await at('2035-02-10T10:01', call('2035-02-11', '10:00', 'Contas atrasadas'))).toEqual(['2035-02-10 18:00 Contas que vencem hoje', '2035-02-11 10:00 Contas atrasadas']);
  // Deleted by him, it does not come back; the next one does.
  await storage.deleteEntry((await entries())[1].id);
  expect(await at('2035-02-10T10:02', call('2035-02-11', '10:00', 'Contas atrasadas'))).toHaveLength(1);
  expect(await at('2035-02-11T18:01', call('2035-02-12', '10:00', 'Contas atrasadas'))).toEqual(['2035-02-12 10:00 Contas atrasadas']);
  // Nothing to pay, and an alarm of his with a time of its own is never touched.
  await storage.saveEntry({ ...model.freshEntry('acordar', null, '2035-02-12', 'alarm'), title: 'Acordar' });
  expect(await at('2035-02-11T19:00', null)).toEqual(['2035-02-12 09:00 Acordar']);
  expect(made).toEqual({ 'contas:2035-02-11': { title: 'Contas atrasadas', day: '2035-02-11', time: '10:00' } });
});

it('só segue o que o painel disser: fora do ar, antigo ou com resposta estranha, nada muda', async () => {
  const alarm = { id: 'contas:2035-01-29', title: 'Contas', day: '2035-01-29', time: '10:00' };
  let body: unknown = { alarm };
  const panel = await fakePanel({ 'GET /api/personal/alarm': () => ({ body }) });
  try {
    expect(await billsCall(panel.address)).toEqual(alarm);
    body = { alarm: null };
    expect(await billsCall(panel.address)).toBeNull();
    for (body of [{}, { alarm: { ...alarm, time: '25:00' } }, { alarm: { title: 'Contas' } }]) expect(await billsCall(panel.address)).toBeUndefined();
    panel.leave();
    expect(await billsCall(panel.address)).toBeUndefined();
  } finally { await panel.close(); }
});
