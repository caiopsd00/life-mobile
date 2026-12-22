import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLifeServer } from '../server/app';
import { compareDatabases, sameDays } from '../server/compare';
import { copiesStore, type SendToMac } from '../server/copies';
import { googleAccess, readScope } from '../server/google';
import { describePhases, releaseStore } from '../server/phases';
import { googleReading } from '../server/reading';
import { countedTables } from '../src/lifeServer/copyFormat';
import type { Phase } from '../src/lifeServer/phaseFormat';

vi.mock('expo', () => import('../server/phone/expo'));
vi.mock('expo-sqlite', () => import('../server/phone/sqlite'));
vi.mock('expo-file-system', () => import('../server/phone/files'));

const phone = '100.64.0.7';
const realFetch = globalThis.fetch;
let folder: string;
let server: ReturnType<typeof createLifeServer>;
let toMac: ReturnType<typeof vi.fn<SendToMac>>;
let copies: ReturnType<typeof copiesStore>;
let reading: ReturnType<typeof googleReading>;
let asked: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-servidor-'));
  toMac = vi.fn<SendToMac>(async () => undefined);
  copies = copiesStore(join(folder, 'copias'), toMac);
  asked = vi.fn<typeof fetch>(async () => Response.json({}));
  globalThis.fetch = asked;
  const google = googleAccess(join(folder, 'google.json'), 'https://life.teste/google/retorno', asked);
  reading = googleReading(join(folder, 'leitura'), copies, google);
  server = createLifeServer({ copies, released: releaseStore(join(folder, 'fase.json')).read, hosts: ['life.teste'], devices: [phone], google, reading });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await copies.deliverPending();
  await new Promise(resolve => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

function call(method: string, path: string, body?: string | Uint8Array, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; text: string; location?: string; body: { error?: string; id?: string; phases?: Phase[] } }>((resolve, reject) => {
    const sent = request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', method, path: path.startsWith('/') ? path : `/api/${path}`,
      headers: { host: 'life.teste', 'x-forwarded-for': phone, 'x-life': '1', ...headers } }, async response => {
      let text = '';
      for await (const piece of response) text += piece;
      resolve({ status: response.statusCode!, text, location: response.headers.location, body: response.headers['content-type']?.includes('json') ? JSON.parse(text) : {} });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

function phoneCopy(source?: string) {
  const path = join(folder, 'celular.db');
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  for (const table of countedTables) db.exec(`CREATE TABLE ${table} (id TEXT)`);
  db.exec("INSERT INTO entries VALUES ('a'), ('b'); INSERT INTO calendars VALUES ('casa'); PRAGMA user_version = 17;");
  db.close();
  const database = new Uint8Array(readFileSync(source ?? path));
  const photo = new Uint8Array([1, 2, 3]);
  const file = (name: string, bytes: Uint8Array) => ({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  const counts: Record<string, number> = { ...Object.fromEntries(countedTables.map(table => [table, 0])), entries: 2, calendars: 1 };
  if (source) {
    const real = new DatabaseSync(source);
    for (const table of countedTables) counts[table] = (real.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
    real.close();
  }
  return { contents: [database, photo], manifest: { files: [file('life.db', database), file('foto/a-1.jpg', photo)], counts, preferences: { 'life.alarm.next-only.v1': '1' } } };
}

async function send({ contents, manifest }: ReturnType<typeof phoneCopy>) {
  const { body: { id } } = await call('POST', 'copia', JSON.stringify(manifest));
  for (const [index, bytes] of contents.entries()) for (let offset = 0; offset < bytes.length; offset += 5000) {
    const piece = bytes.slice(offset, offset + 5000);
    expect((await call('PUT', `copia/${id}?arquivo=${index}&de=${offset}`, piece)).status).toBe(200);
    // The answer can be lost on the way: the same piece again changes nothing.
    if (offset === 0) expect((await call('PUT', `copia/${id}?arquivo=${index}&de=${offset}`, piece)).status).toBe(200);
  }
  return call('POST', `copia/${id}/fim`);
}
const kept = () => readdirSync(join(folder, 'copias'));

it('keeps a copy only after checking it, and takes it to the Mac', async () => {
  toMac.mockRejectedValueOnce(new Error('Mac dormindo'));
  const copy = phoneCopy();
  expect((await send(copy)).status).toBe(200);
  await copies.deliverPending();
  const [saved] = copies.list();
  expect(readFileSync(join(folder, 'copias', saved.name, 'life.db'))).toEqual(Buffer.from(copy.contents[0]));
  expect(saved).toMatchObject({ version: 17, mac: { error: 'Mac dormindo' } });
  expect((await call('GET', 'fases')).body.phases![0]).toMatchObject({ state: 'checking', note: expect.stringContaining('Falta o Mac') });
  await copies.deliverPending();
  expect(copies.list()[0].mac).toEqual({ at: expect.any(Number) });
  expect(toMac).toHaveBeenCalledTimes(2);
});

it('refuses a copy that differs from the phone, without touching the one already kept', async () => {
  await send(phoneCopy());
  const before = kept();
  const damaged = phoneCopy();
  damaged.contents[0] = damaged.contents[0].slice();
  damaged.contents[0][200] ^= 1;
  expect((await send(damaged)).body.error).toContain('diferente do que saiu');
  const short = phoneCopy();
  short.manifest.counts.entries = 3;
  expect((await send(short)).body.error).toContain('2 itens em entries');
  const { body: { id } } = await call('POST', 'copia', JSON.stringify(phoneCopy().manifest));
  expect((await call('PUT', `copia/${id}?arquivo=0&de=9000`, new Uint8Array(10))).status).toBe(400);
  expect((await call('POST', `copia/${id}/fim`)).status).toBe(400);
  const outside = phoneCopy().manifest;
  outside.files[1].name = 'foto/../../fora.jpg';
  expect((await call('POST', 'copia', JSON.stringify(outside))).status).toBe(400);
  expect(kept()).toEqual(before);
  expect(existsSync(join(folder, 'fora.jpg'))).toBe(false);
});

it('answers only the listed devices, by its own address', async () => {
  expect((await call('GET', 'fases', undefined, { 'x-forwarded-for': '100.64.0.9' })).status).toBe(403);
  expect((await call('GET', 'fases', undefined, { 'x-forwarded-for': `${phone}, 100.64.0.9` })).status).toBe(403);
  expect((await call('GET', 'fases', undefined, { host: 'outro.site' })).status).toBe(403);
  expect((await call('POST', 'copia', '{}', { 'x-life': '' })).status).toBe(403);
  expect((await call('GET', 'fases')).status).toBe(200);
});

it('keeps the later steps locked, with nothing to press', () => {
  const releases = releaseStore(join(folder, 'fase.json'));
  expect(releases.read()).toBe(1);
  expect(describePhases(1, []).map(phase => [phase.state, phase.actions.length])).toEqual([['ready', 1], ['locked', 0], ['locked', 0], ['locked', 0]]);
  expect(() => releases.save(5)).toThrow();
  releases.save(2);
  expect(releases.read()).toBe(2);
});

const mail = 'eu@exemplo.com';
const event = (id: string, summary: string, etag = 'v1') => ({ id, etag, iCalUID: `${id}@google.com`, status: 'confirmed', summary,
  start: { dateTime: '2030-01-10T10:00:00-03:00' }, end: { dateTime: '2030-01-10T11:00:00-03:00' } });
/** Google as it is now: every request that reaches it is recorded. */
function google(events: ReturnType<typeof event>[]) {
  asked.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'acesso', refresh_token: 'renova', expires_in: 3600, scope: readScope });
    expect(init?.method ?? 'GET').toBe('GET');
    if (url.includes('/calendarList/primary')) return Response.json({ id: mail });
    if (url.includes('/calendarList')) return Response.json({ items: [{ id: mail, summary: 'Eu', primary: true, accessRole: 'owner', backgroundColor: '#123456', timeZone: 'America/Sao_Paulo' }] });
    return Response.json({ items: events, nextSyncToken: 'marca' });
  });
}

/** The phone's database, made by the Life's own sync in another process, with a commitment waiting to be sent. */
function phoneDatabase(events: ReturnType<typeof event>[]) {
  const path = join(folder, 'celular');
  mkdirSync(path);
  const root = new URL('../', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    await import('${root}server/loader.ts');
    (await import('${root}server/phone/sqlite.ts')).useDatabaseFolder(${JSON.stringify(path)});
    (await import('${root}server/phone/expo.ts')).useAccounts(async email => ({ email, accessToken: 'celular' }));
    globalThis.fetch = async url => Response.json(String(url).includes('/calendarList')
      ? { items: [{ id: '${mail}', summary: 'Eu', primary: true, accessRole: 'owner', backgroundColor: '#123456', timeZone: 'America/Sao_Paulo' }] }
      : { items: ${JSON.stringify(events)}, nextSyncToken: 'marca' });
    const storage = await import('${root}src/storage/index.ts');
    await storage.connectGoogleAccount('${mail}');
    await (await import('${root}src/googleCalendar/sync.ts')).syncGoogleCalendars();
    process.exit();`], { stdio: 'pipe' });
  const db = new DatabaseSync(join(path, 'life.db'));
  db.exec(`UPDATE google_accounts SET can_create = 1; UPDATE google_sources SET write_email = '${mail}';
    INSERT INTO google_outbox (entry_id, body) VALUES ('espera', '{}'); PRAGMA journal_mode = DELETE;`);
  db.close();
  return join(path, 'life.db');
}
const post = (path: string, form: Record<string, string>, origin = 'https://life.teste') => call('POST', path, new URLSearchParams(form).toString(), { origin });

it('reads Google with the authorization given on the page, never writes, and says what differs from the phone', async () => {
  const phoneFile = phoneDatabase([event('a', 'Igual'), event('b', 'Antes'), event('c', 'Lido errado')]);
  const db = new DatabaseSync(phoneFile);
  db.exec("UPDATE entries SET body = json_set(body, '$.title', 'Outro') WHERE json_extract(body, '$.googleEventId') = 'c'");
  db.close();
  expect((await send(phoneCopy(phoneFile))).status).toBe(200);
  const kept = join(folder, 'copias', copies.list()[0].name, 'life.db');
  const before = readFileSync(kept);

  expect((await call('GET', '/google')).status).toBe(404);
  expect((await call('POST', 'fases/2', '{}')).status).toBe(400);
  releaseStore(join(folder, 'fase.json')).save(2);
  expect((await call('POST', 'fases/2', '{}')).body.error).toContain('Conecte');
  const client = { id: '1-abc.apps.googleusercontent.com', secret: 'segredo-de-teste' };
  expect((await post('/google/cliente', client, 'https://outro.site')).status).toBe(403);
  expect((await post('/google/cliente', client)).text).not.toContain('segredo-de-teste');
  expect((await post('/google/conectar', { email: 'outra@exemplo.com' })).status).toBe(404);
  const consent = new URL((await post('/google/conectar', { email: mail })).location!);
  expect(consent.searchParams.get('scope')).toBe(readScope);

  google([event('a', 'Igual'), event('b', 'Depois', 'v2'), event('c', 'Lido errado'), event('d', 'Novo')]);
  const back = `/google/retorno?code=1&state=${consent.searchParams.get('state')}`;
  expect((await call('GET', back.replace('state=', 'state=x'))).text).toContain('não é do último pedido');
  const again = new URL((await post('/google/conectar', { email: mail })).location!);
  expect((await call('GET', `/google/retorno?code=1&state=${again.searchParams.get('state')}`)).text).toContain('Tudo conectado');
  await reading.run();

  expect(reading.state()).toMatchObject({ running: false, problem: undefined, last: {
    events: { same: 2, explained: 2, unexplained: 0 }, entries: { same: 1, explained: 2, unexplained: 1 }, samples: [expect.stringMatching(/^item .*title/)] } });
  expect((await call('GET', 'fases')).body.phases![1]).toMatchObject({ state: 'checking', note: expect.stringContaining('1 diferença para') });
  expect(readFileSync(kept)).toEqual(before);
  await expect(globalThis.fetch('https://www.googleapis.com/calendar/v3/x', { method: 'POST' })).rejects.toThrow('só lê');
  await expect(globalThis.fetch('https://exemplo.com')).rejects.toThrow('só lê');
});

it('ignores a forgotten cancellation only when the series shows the same days', async () => {
  const { DateTime } = await import('luxon');
  const { occurrences } = await import('../src/model');
  const now = DateTime.fromISO('2030-01-10').toMillis();
  const cancelled = (day: string) => ({ ...event(`serie_${day.replaceAll('-', '')}`, 'Treino'), status: 'cancelled', recurringEventId: 'serie', iCalUID: 'serie@google.com',
    originalStartTime: { dateTime: `${day}T10:00:00-03:00`, timeZone: 'America/Sao_Paulo' } });
  const series = { ...event('serie', 'Treino'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'],
    start: { dateTime: '2030-01-10T10:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2030-01-10T11:00:00-03:00', timeZone: 'America/Sao_Paulo' } };
  const compare = (forgotten: string) => {
    const [mine, theirs] = [[series, cancelled(forgotten)], [series]].map(events => {
      rmSync(join(folder, 'celular'), { recursive: true, force: true });
      const path = join(folder, `${events.length}.db`);
      rmSync(path, { force: true });
      renameSync(phoneDatabase(events), path);
      return path;
    });
    return compareDatabases(mine, theirs, sameDays(occurrences, now));
  };
  // Before the series starts, nothing shows; in the middle of it, the cancelled day would come back.
  expect(compare('2030-01-02')).toMatchObject({ events: { forgotten: 1 }, entries: { same: 1, unexplained: 0 } });
  expect(compare('2030-01-12')).toMatchObject({ events: { forgotten: 1 }, entries: { same: 0, unexplained: 1 } });
}, 20_000);
