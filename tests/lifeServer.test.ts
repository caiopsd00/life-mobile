import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLifeServer } from '../server/app';
import { compareDatabases } from '../server/compare';
import { copiesStore, type Mac } from '../server/copies';
import { entries } from '../server/entries';
import { googleAccess, scopes } from '../server/google';
import { describePhases, releaseStore } from '../server/phases';
import { googleReading } from '../server/reading';
import { onlyInAgendas } from '../server/testAgenda';
import { keptLife } from '../server/keptLife';
import { phoneMirror } from '../server/mirror';
import { lifeView } from '../server/viewing';
import { type MirrorBatch, mirrored, type MirrorRow, mirrorTables } from '../core/protocol/mirrorFormat';
import { webPage } from '../server/webPage';
import { testAgendas, writingTest } from '../server/writingTest';
import { projectGoogleCalendar } from '../core/googleCalendar/projection';
import { countedTables } from '../core/protocol/copyFormat';
import type { Phase } from '../core/protocol/phaseFormat';
import { currentPhaseRun, runPhaseAction, watchPhaseRun } from '../src/lifeServer/phaseRun';
import { FakeGoogle } from './support/fakeGoogle';

const phone = '100.64.0.7';
/** The addresses of the device behind each one. */
const privateNetwork: Record<string, string[]> = { 'fd7a:115c:a1e0::7': [phone, 'fd7a:115c:a1e0::7'], 'fd7a:115c:a1e0::9': ['100.64.0.9', 'fd7a:115c:a1e0::9'], '2001:db8::7': [phone] };
const mail = 'eu@exemplo.com';
const other = 'outra@exemplo.com';
let folder: string;
let server: Server;
const mac = { ready: vi.fn<Mac['ready']>(async () => undefined), send: vi.fn<Mac['send']>(async () => undefined) };
let free: number;
let copies: ReturnType<typeof copiesStore>;
let reading: ReturnType<typeof googleReading>;
let writing: ReturnType<typeof writingTest>;
let view: ReturnType<typeof lifeView>;
let mirror: ReturnType<typeof phoneMirror>;
let central: ReturnType<typeof keptLife>;

const event = (id: string, summary: string, etag = 'v1') => ({ id, etag, iCalUID: `${id}@google.com`, status: 'confirmed', summary,
  start: { dateTime: '2030-01-10T10:00:00-03:00' } as { dateTime: string; timeZone?: string }, end: { dateTime: '2030-01-10T11:00:00-03:00' } as { dateTime: string; timeZone?: string } });
/** Google as it is now: the events of each account, which has one agenda with its own address, and also uses it as its access. */
let agendas: Record<string, ReturnType<typeof event>[]>;
/** What Google answers to who already read everything. */
let changes: ReturnType<typeof event>[];
/** The accounts Google no longer lets in, and the requests that go wrong, by the end of their address: with 599, whoever asked dies there. */
let expired: string[];
let failing: Record<string, number>;
/** What Google grants to who authorizes, and for how many seconds, if not for good. */
let granted: string;
let lasting: number | undefined;
/** The Google that also takes what is written, for the test of writing. */
let written: FakeGoogle;
/** What reached Google. */
let arrived: string[];
let google: Server;

function answer(method: string, { pathname, searchParams }: URL, account: string, body = ''): object {
  if (method === 'POST') {
    const created = JSON.parse(body) as ReturnType<typeof event>;
    agendas[account].push({ ...created, etag: 'v1', iCalUID: `${created.id}@google.com`, status: 'confirmed' });
    return agendas[account].at(-1)!;
  }
  if (pathname.endsWith('/calendarList')) return { items: [{ id: account, summary: 'Agenda', primary: true, accessRole: 'owner', backgroundColor: '#123456', timeZone: 'America/Sao_Paulo' }] };
  return { items: searchParams.has('syncToken') ? changes : agendas[account], nextSyncToken: 'marca' };
}
/** The network of the server itself, which only asks for authorizations. */
const network: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname !== 'oauth2.googleapis.com') return Response.json(answer('GET', url, new Headers(init!.headers).get('authorization')!.slice(7)));
  const form = new URLSearchParams(String(init!.body));
  const account = form.get('code') ?? form.get('refresh_token')!;
  return expired.includes(account) ? Response.json({ error: 'invalid_grant' }, { status: 400 })
    : Response.json({ access_token: account, refresh_token: account, expires_in: 3600, scope: `openid https://www.googleapis.com/auth/userinfo.email ${granted}`,
      id_token: `x.${Buffer.from(JSON.stringify({ email: account })).toString('base64url')}.x`, refresh_token_expires_in: lasting });
};
/** The network of the processes that run the Life's code. At every answer they also try to write, which has to stop before it gets here. */
const childNetwork = `const send = fetch;
  globalThis.fetch = async (url, init) => {
    const answer = await send(String(url).replace('https://www.googleapis.com', process.env.LIFE_TEST_GOOGLE), init);
    if (answer.status === 599) process.kill(process.pid, 'SIGKILL');
    if (init.method === 'GET') await fetch(url, { ...init, method: 'DELETE' }).catch(() => undefined);
    return answer;
  };`;

beforeEach(async () => {
  changes = [];
  folder = mkdtempSync(join(tmpdir(), 'life-servidor-'));
  mac.ready.mockReset();
  mac.send.mockReset();
  free = Infinity;
  [agendas, expired, failing, arrived, granted, lasting] = [{}, [], {}, [], scopes.read, undefined];
  written = new FakeGoogle({ id: mail, summary: 'Pessoal' });
  google = createServer(async (request, response) => {
    let body = '';
    for await (const piece of request) body += piece;
    if (granted === scopes.test) {
      const answer = await written.fetch(`https://www.googleapis.com${request.url}`, { method: request.method, body: body || undefined });
      response.writeHead(answer.status).end(await answer.text());
      return;
    }
    const url = new URL(request.url!, 'http://google');
    arrived.push(`${request.method} ${url.pathname}`);
    response.writeHead(Object.entries(failing).find(([end]) => decodeURIComponent(url.pathname).endsWith(end))?.[1] ?? (request.method === 'DELETE' ? 403 : 200))
      .end(JSON.stringify(answer(request.method!, url, request.headers.authorization!.slice(7), body)));
  });
  await new Promise<void>(resolve => { google.listen(0, '127.0.0.1', resolve); });
  vi.stubEnv('LIFE_TEST_GOOGLE', `http://127.0.0.1:${(google.address() as AddressInfo).port}`);
  vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent(childNetwork)}`);

  copies = copiesStore(join(folder, 'copias'), mac, undefined, () => free);
  const access = googleAccess(join(folder, 'google.json'), 'https://life.teste/google/retorno', network);
  mirror = phoneMirror(join(folder, 'espelho'));
  reading = googleReading(join(folder, 'leitura'), copies, access, mirror);
  writing = writingTest(join(folder, 'teste'), copies, access, { pause: 5, fetcher: written.fetch as typeof fetch });
  view = lifeView(reading.shown);
  central = keptLife(join(folder, 'central'), access);
  const page = join(folder, 'pagina');
  mkdirSync(join(page, 'assets'), { recursive: true });
  writeFileSync(join(page, 'index.html'), '<title>Life</title>');
  writeFileSync(join(page, 'assets/life-1.js'), 'life()');
  server = createLifeServer({ openRouter: {} as never, attachments: {} as never, copies, released: releaseStore(join(folder, 'fase.json')).read, hosts: ['life.teste'], devices: [phone], google: access, reading, writing, mirror, view, life: central, web: webPage(page, 'life.teste'),
    addressesOf: async address => privateNetwork[address] ?? Promise.reject(new Error('sem resposta')) });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  view.close();
  await copies.deliverPending();
  await Promise.all([server, google].map(item => new Promise(resolve => item.close(resolve))));
  await mirror.close();
  await central.close();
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

/** A database with little more than the tables a copy counts. */
function smallDatabase() {
  const path = join(folder, 'pequeno.db');
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec(`BEGIN; ${countedTables.map(table => `CREATE TABLE ${table} (id TEXT, email TEXT);`).join(' ')}
    INSERT INTO entries (id) VALUES ('a'), ('b'); INSERT INTO calendars (id) VALUES ('casa'); PRAGMA user_version = 17; COMMIT;`);
  db.close();
  return path;
}
function phoneCopy(source = smallDatabase()) {
  const db = new DatabaseSync(source);
  const counts = Object.fromEntries(countedTables.map(table => [table, (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total]));
  db.close();
  const database = new Uint8Array(readFileSync(source));
  const photo = new Uint8Array([1, 2, 3]);
  const file = (name: string, bytes: Uint8Array) => ({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  return { contents: [database, photo], manifest: { files: [file('life.db', database), file('foto/a-1.jpg', photo)], counts,
    preferences: { 'life.alarm.next-only.v1': '1', 'life.profile': JSON.stringify({ id: 'perfil', name: 'Perfil de teste', email: mail }) } } };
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
  // With nowhere to pack the copy, it shows whether that was tried.
  vi.stubEnv('TMPDIR', join(folder, 'nao-existe'));
  mac.ready.mockRejectedValue(new Error('Mac dormindo'));
  const copy = phoneCopy();
  expect((await send(copy)).status).toBe(200);
  await copies.deliverPending();
  const [saved] = copies.list();
  expect(readFileSync(join(folder, 'copias', saved.name, 'life.db'))).toEqual(Buffer.from(copy.contents[0]));
  expect(saved).toMatchObject({ version: 17, mac: { error: 'Mac dormindo' } });
  expect((await call('GET', 'fases')).body.phases![0]).toMatchObject({ state: 'checking', note: expect.stringContaining('Falta o Mac') });
  mac.ready.mockResolvedValue(undefined);
  await copies.deliverPending();
  expect(copies.list()[0].mac).toEqual({ error: expect.stringContaining('ENOENT') });
  expect(mac.send).not.toHaveBeenCalled();
  vi.stubEnv('TMPDIR', folder);
  await copies.deliverPending();
  expect(copies.list()[0].mac).toEqual({ at: expect.any(Number) });
  expect(mac.send).toHaveBeenCalledTimes(1);

  // Not even a result that cannot be noted, as with a full disk, reaches whoever asked for the delivery.
  const logged = vi.spyOn(console, 'error').mockReturnValue(undefined);
  await send(phoneCopy());
  mac.send.mockImplementationOnce(async (_file, name) => rmSync(join(folder, 'copias', name), { recursive: true }));
  await copies.deliverPending();
  expect(logged).toHaveBeenCalled();
});

it('gives back a copy it keeps, in pieces, and nothing outside it', async () => {
  const copy = phoneCopy();
  await send(copy);
  const [{ name }] = copies.list();
  const later = phoneCopy();
  Object.assign(later.manifest, { beforeRestore: true });
  await send(later);
  const listed = JSON.parse((await call('GET', 'copias')).text).copies;
  expect(listed).toHaveLength(2);
  expect(listed).toEqual(expect.arrayContaining([{ name, at: expect.any(Number), version: 17, counts: copy.manifest.counts }, expect.objectContaining({ beforeRestore: true })]));
  const path = `copia/${name}`;
  expect((await call('GET', path)).body).toEqual(copy.manifest);
  expect((await call('GET', `${path}?arquivo=1&de=1`)).text).toBe('\u0002\u0003');
  expect((await call('GET', `${path}?arquivo=1&de=3`)).text).toBe('');
  for (const wrong of ['copia/..', 'copia/%2e%2e?arquivo=0&de=0', 'copia/outra', `${path}?arquivo=9&de=0`, `${path}?arquivo=0&de=-1`]) expect((await call('GET', wrong)).status).not.toBe(200);
  expect((await call('GET', 'copias', undefined, { 'x-life': '' })).status).toBe(403);
  expect((await call('GET', 'fases')).body.phases![0].actions.map(({ kind }) => kind)).toEqual(['copy', 'restore']);
});

it('leaves out a copy damaged on the disk, and does not take it to the Mac', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  mac.ready.mockRejectedValue(new Error('Mac dormindo'));
  await send(phoneCopy());
  await send(phoneCopy());
  await copies.deliverPending();
  const [unread, emptied] = copies.list();
  writeFileSync(join(copies.path(unread.name), 'copia.json'), '');
  writeFileSync(join(copies.path(emptied.name), 'life.db'), '');
  mac.ready.mockResolvedValue(undefined);
  await copies.deliverPending();
  expect(copies.list()).toMatchObject([{ name: emptied.name, mac: { error: expect.stringContaining('mudou depois de conferida') } }]);
  expect(mac.send).not.toHaveBeenCalled();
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
  // The one that stopped halfway leaves with the next, which only starts with room for it.
  const start = () => call('POST', 'copia', JSON.stringify(phoneCopy().manifest));
  await start();
  await start();
  expect(kept()).toHaveLength(before.length + 1);
  free = 1_000_000;
  expect((await start()).body.error).toContain('Falta espaço');
  expect(kept()).toEqual(before);
});

it('answers only the listed devices, by its own address', async () => {
  expect((await call('GET', 'fases', undefined, { 'x-forwarded-for': '100.64.0.9' })).status).toBe(403);
  expect((await call('GET', 'fases', undefined, { 'x-forwarded-for': `${phone}, 100.64.0.9` })).status).toBe(403);
  expect((await call('GET', 'fases', undefined, { host: 'outro.site' })).status).toBe(403);
  expect((await call('POST', 'copia', '{}', { 'x-life': '' })).status).toBe(403);
  expect((await call('GET', '//')).status).toBe(404);
  expect((await call('GET', 'fases')).status).toBe(200);
  // By IPv6, only a device the private network says is a listed one.
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const byIPv6 = ['fd7a:115c:a1e0::7', 'fd7a:115c:a1e0::9', 'fd7a:115c:a1e0::8', '2001:db8::7'].map(address => call('GET', 'fases', undefined, { 'x-forwarded-for': address }));
  expect((await Promise.all(byIPv6)).map(({ status }) => status)).toEqual([200, 403, 403, 403]);
});

it('keeps the later steps locked, with nothing to press', () => {
  const releases = releaseStore(join(folder, 'fase.json'));
  expect(releases.read()).toBe(1);
  expect(describePhases(1, []).map(phase => [phase.state, phase.actions.length])).toEqual([['ready', 1], ['locked', 0], ['locked', 0], ['locked', 0]]);
  expect(() => releases.save(6)).toThrow();
  releases.save(2);
  expect(releases.read()).toBe(2);
});

it('answers each request only from its step on, and nothing that has no step', async () => {
  // Before any step is released, only the copy goes in, and only what there is comes out.
  expect(Object.keys(entries).filter(entry => entries[entry] === 1)).toEqual(['GET fases', 'GET copias', 'POST copia', 'GET copia/*', 'PUT copia/*', 'POST copia/*/fim', 'GET vida', 'POST vida']);
  const releases = releaseStore(join(folder, 'fase.json'));
  for (const [entry, phase] of Object.entries(entries).filter(([, phase]) => phase > 1)) {
    const [method, path] = entry.replace(/\*+/, 'algo').split(' ');
    expect((await call(method, path, undefined, { 'x-life': '' })).status, entry).toBe(403);
    releases.save(phase - 1);
    expect(await call(method, path, undefined, { 'x-painel': '1' }), entry).toMatchObject({ status: 400, body: { error: 'Esta fase ainda não foi liberada.' } });
  }
  releases.save(5);
  for (const entry of ['GET outra', 'POST fases/6', 'POST troca/outra', 'GET copia/a/b', 'POST espelho/outra']) {
    const [method, path] = entry.split(' ');
    expect(await call(method, path), entry).toMatchObject({ status: 404, body: { error: 'Endereço desconhecido.' } });
  }
  for (const kept of ['{}', '[]', 'null', '{"fase":4}', '{"released":"x"}', '{"released":9}']) {
    writeFileSync(join(folder, 'fase.json'), kept);
    expect(await call('GET', 'troca/marca'), kept).toMatchObject({ status: 400, body: { error: 'Esta fase ainda não foi liberada.' } });
  }
});

const run = promisify(execFile);
/** The Life on the phone, in a process of its own: connects the accounts, does what the user did with it and syncs. Gives its database, with a commitment waiting to be sent. */
async function phoneDatabase(accounts = [mail], use = '') {
  const path = join(folder, 'celular');
  mkdirSync(path, { recursive: true });
  const root = new URL('..', import.meta.url).href;
  await run(process.execPath, ['--input-type=module', '-e', `
    await import('${root}server/loader.ts');
    const allow = async email => ({ email, accessToken: email });
    (await import('${root}server/device.ts')).runHere(${JSON.stringify(path)}, { read: allow, write: allow });
    const storage = await import('${root}core/storage/index.ts');
    const model = await import('${root}core/model/index.ts');
    for (const email of ${JSON.stringify(accounts)}) { await storage.connectGoogleAccount(email); await storage.setGoogleWritePermission(email, true); }
    ${use}
    await (await import('${root}core/googleCalendar/sync.ts')).syncGoogleCalendars();
    process.exit();`]);
  const db = new DatabaseSync(join(path, 'life.db'));
  db.exec("INSERT OR IGNORE INTO google_outbox (entry_id, body) VALUES ('espera', '{}'); PRAGMA journal_mode = DELETE;");
  db.close();
  return join(path, 'life.db');
}
const post = (path: string, form: Record<string, string>, origin = 'https://life.teste') => call('POST', path, new URLSearchParams(form).toString(), { origin });
const client = { id: '1-abc.apps.googleusercontent.com', secret: 'segredo-de-teste' };
/** Connects an account to the server, on its page and on Google's, where he may enter with another one. */
async function connect(email: string, entered = email, purpose: keyof typeof scopes = 'read') {
  const consent = new URL((await post({ read: '/google/conectar', test: '/google/teste', write: '/google/escrever' }[purpose], { email })).location!);
  expect(consent.searchParams.get('scope')).toBe(`openid email ${scopes[purpose]}`);
  return call('GET', `/google/retorno?code=${entered}&state=${consent.searchParams.get('state')}`);
}
const phaseNow = async (id: number) => (await call('GET', 'fases')).body.phases![id - 1];
const secondPhase = () => phaseNow(2);

it('reads Google with the authorization given on the page, never writes, and says what differs from the phone', async () => {
  // The Life does not show an event of every hour, and says so when it first reads one.
  const hourly = { ...event('h', 'De hora em hora'), recurrence: ['RRULE:FREQ=HOURLY'] };
  agendas = { [mail]: [event('a', 'Igual'), event('b', 'Antes'), event('c', 'Lido errado'), event('e', 'Apagado'), hourly] };
  const phoneFile = await phoneDatabase();
  const db = new DatabaseSync(phoneFile);
  db.exec(`UPDATE entries SET body = json_set(body, '$.title', 'Outro', '$.googlePush', json('{"moving":"${mail}"}')) WHERE json_extract(body, '$.googleEventId') = 'c'`);
  db.close();
  expect((await send(phoneCopy(phoneFile))).status).toBe(200);
  const kept = join(folder, 'copias', copies.list()[0].name, 'life.db');
  const before = readFileSync(kept);

  expect((await call('GET', '/google')).status).toBe(404);
  expect((await call('POST', 'fases/2', '{}')).status).toBe(400);
  releaseStore(join(folder, 'fase.json')).save(2);
  expect((await call('POST', 'fases/2', '{}')).body.error).toContain('Conecte');
  expect((await post('/google/cliente', client, 'https://outro.site')).status).toBe(403);
  expect((await post('/google/cliente', client)).text).not.toContain('segredo-de-teste');
  expect((await post('/google/conectar', { email: other })).status).toBe(404);
  await post('/google/conectar', { email: mail });
  expect((await call('GET', `/google/retorno?code=${mail}&state=outro`)).text).toContain('não é do último pedido');
  // Neither the access of another account nor one that could write is kept.
  expect((await connect(mail, other)).text).toContain('outra conta');
  granted = 'https://www.googleapis.com/auth/calendar';
  expect((await connect(mail)).text).toContain('não foi só a de leitura das agendas');
  granted = scopes.read;
  expect((await call('GET', '/google')).text).toContain(`Conectar ${mail}`);

  agendas = { [mail]: [event('a', 'Igual'), event('b', 'Depois', 'v2'), event('c', 'Lido errado'), event('d', 'Novo'), { ...event('e', 'Apagado', 'v2'), status: 'cancelled' }, hourly] };
  arrived = [];
  // Without knowing where a moved event went, the Life leaves its agendas for later, with no problem to tell: nothing was compared.
  failing = { '/events/c': 500 };
  expect((await connect(mail)).text).toContain('Tudo conectado');
  await reading.run();
  expect(reading.state()).toMatchObject({ running: false, problem: expect.stringContaining('não foi lido inteiro'), last: undefined });
  failing = { '/events/c': 404 };
  await reading.run();
  expect(reading.state()).toMatchObject({ running: false, problem: undefined, last: {
    events: { same: 3, explained: 3, unexplained: 0 }, entries: { same: 1, explained: 3, unexplained: 1 }, samples: [expect.stringMatching(/^item .*title/)] } });
  expect(await secondPhase()).toMatchObject({ state: 'checking', note: expect.stringContaining('1 diferença para') });
  expect(readFileSync(kept)).toEqual(before);
  expect(arrived).not.toEqual([]);
  expect(arrived.filter(request => !request.startsWith('GET '))).toEqual([]);

  // Google says when the authorization ends: near that, the step tells him to give it again.
  const hour = 60 * 60;
  lasting = 100 * hour;
  await reading.run();
  expect((await secondPhase()).actions).toMatchObject([{ label: 'Ler de novo' }]);
  lasting = 50 * hour;
  await reading.run();
  expect(await secondPhase()).toMatchObject({ note: expect.stringContaining('vence em'), actions: [{ label: 'Ler de novo' }, { label: 'Renovar o Google', url: 'https://life.teste/google' }] });
  lasting = undefined;
  await connect(mail);
  await reading.run();
  expect((await secondPhase()).actions).toMatchObject([{ label: 'Ler de novo' }]);

  // Google ends an authorization by itself: the way to give another is there again.
  expired = [mail];
  await reading.run();
  expect(await secondPhase()).toMatchObject({ note: expect.stringContaining('Falta conectar 1 conta'), actions: [{ label: 'Conectar o Google' }] });
  expect((await call('GET', '/google')).text).toContain(`Conectar ${mail}`);
});

it('only changes his agendas with an authorization of its own, whole, asked for once the last step is released', async () => {
  await send(phoneCopy(await phoneDatabase()));
  const release = releaseStore(join(folder, 'fase.json')).save;
  release(4);
  await post('/google/cliente', client);
  expect((await call('GET', '/google')).text).not.toContain('Mudar os seus compromissos');
  expect((await post('/google/escrever', { email: mail })).status).toBe(404);
  await connect(mail);
  release(5);
  expect(await phaseNow(5)).toMatchObject({ state: 'ready', note: expect.stringContaining(`na conta do Google: ${mail}`), actions: [{ kind: 'open', label: 'Permitir mudanças no Google', url: 'https://life.teste/google' }] });
  expect((await call('GET', '/google')).text).toContain(`Permitir ${mail}`);

  // With a box left empty on Google's page, and with more than what was asked, nothing is kept.
  expect((await connect(mail, mail, 'write')).text).toContain('Faltou marcar uma permissão');
  granted = `${scopes.write} https://www.googleapis.com/auth/calendar`;
  expect((await connect(mail, mail, 'write')).text).toContain('não foi só a de ver as agendas e mudar os eventos delas');
  expect((await phaseNow(5)).actions).toMatchObject([{ label: 'Permitir mudanças no Google' }]);
  granted = scopes.write;
  expect((await connect(mail, mail, 'write')).text).toContain('Tudo permitido');
  expect(await phaseNow(5)).toMatchObject({ note: expect.stringMatching(/^O celular ainda está mandando tudo/), actions: [] });
  expect(JSON.parse(readFileSync(join(folder, 'google.json'), 'utf8'))).toMatchObject({ accounts: { [mail]: mail }, write: { [mail]: mail } });

  // Google ends it by itself: what reads goes on, and the way to give it again is there.
  expired = [mail];
  await expect(googleAccess(join(folder, 'google.json'), '', network).credential(mail, 'write')).rejects.toThrow('Conecte de novo');
  expect((await call('GET', '/google')).text).toMatch(new RegExp(`Permitir ${mail}.*Renovar ${mail}`, 's'));
});

it('starts over from each new copy, and a reading that dies halfway leaves nothing that looks right', async () => {
  releaseStore(join(folder, 'fase.json')).save(2);
  agendas = { [mail]: [event('a', 'Um'), event('b', 'Dois')], [other]: [event('x', 'Trabalho')] };
  await send(phoneCopy(await phoneDatabase()));
  await post('/google/cliente', client);
  await connect(mail);
  await reading.run();
  const [first] = copies.list();
  expect(reading.state()).toMatchObject({ problem: undefined, last: { copy: first.name, agendas: { same: 1 }, events: { same: 2 }, entries: { same: 2 }, samples: [] } });

  // A day of use: something done, a commitment created in the Life and another account.
  await send(phoneCopy(await phoneDatabase([mail, other], `
    const { calendars, revision } = await storage.loadOverview();
    const [done] = await storage.loadEntriesBetween('2030-01-01', '2030-12-31', revision);
    await storage.saveEntry({ ...done, status: 'done' }, done);
    await storage.queueGoogleCreation({ ...model.freshEntry('11111111-2222-4333-8444-555555555555', calendars[0].id, '2030-03-03'), title: 'Criado no Life', startTime: '10:00', endTime: '11:00', endDay: '2030-03-03' });`)));
  expect(agendas[mail]).toHaveLength(3);
  expect((await secondPhase()).note).toContain('Falta conectar 1 conta');
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  failing = { [`${other}/events`]: 599 };
  await connect(other);
  await reading.run();
  expect(reading.state()).toMatchObject({ running: false, problem: expect.stringContaining('parou no meio'), last: { copy: first.name } });

  failing = {};
  await reading.run();
  const second = copies.list()[1];
  const all = (same: number) => ({ same, explained: 0, unexplained: 0 });
  expect(reading.state()).toMatchObject({ problem: undefined, last: { copy: second.name, agendas: all(2), events: all(4), entries: all(4), samples: [] } });
  expect(readdirSync(join(folder, 'leitura')).sort()).toEqual([second.name, 'ultima.json']);
}, 30_000);

it('shows on the computer what the last reading left, without a way to change it', async () => {
  const ask = async (question: object) => JSON.parse((await call('POST', 'vida', JSON.stringify(question))).text);
  expect((await call('GET', 'vida')).body.error).toContain('faça a cópia');
  expect(await call('GET', '/')).toMatchObject({ status: 200, text: '<title>Life</title>' });
  expect((await call('GET', '/assets/life-1.js')).text).toBe('life()');
  expect((await call('GET', '/assets/../../google.json')).status).toBe(404);
  expect((await call('GET', '/', undefined, { 'x-forwarded-for': '100.64.0.9' })).status).toBe(403);

  releaseStore(join(folder, 'fase.json')).save(2);
  agendas = { [mail]: [event('a', 'Um'), event('b', 'Dois')] };
  await send(phoneCopy(await phoneDatabase()));
  await post('/google/cliente', client);
  await connect(mail);
  await reading.run();
  const shown = async () => {
    const { entries } = await ask({ read: 'between', args: ['2030-01-01', '2030-12-31'] }) as { entries: [string, string][] };
    const { bodies } = await ask({ bodies: entries.map(([id]) => id) }) as { bodies: [string, string, { title: string }][] };
    return { entries, titles: bodies.map(([,, { title }]) => title).sort() };
  };
  const state = async () => JSON.parse((await call('GET', 'vida')).text) as { version: string; phone: { at: number; live: boolean }; google: { at: number } };
  const before = await state();
  expect(before).toMatchObject({ phone: { at: copies.list()[0].at, live: false }, google: { at: reading.state().last!.at } });
  const first = await shown();
  expect(first.titles).toEqual(['Dois', 'Um']);

  // Only what changed goes again.
  changes = [event('b', 'Outro nome', 'v2')];
  await reading.run();
  expect((await state()).version).not.toBe(before.version);
  const second = await shown();
  expect(second.titles).toEqual(['Outro nome', 'Um']);
  expect(second.entries.filter(([, mark]) => first.entries.some(([, old]) => old === mark))).toHaveLength(1);

  // A new copy that could not be read over yet leaves on the page what was there.
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const newer = phoneCopy(await phoneDatabase());
  failing = { [`${mail}/events`]: 599 };
  await send(newer);
  await reading.run();
  expect(await state()).toMatchObject({ phone: { at: copies.list()[0].at }, google: { problem: expect.stringContaining('parou no meio') } });
  expect((await shown()).titles).toEqual(second.titles);

  expect((await call('POST', 'vida', JSON.stringify({ read: 'saveEntry', args: [{}] }))).status).toBe(400);
  expect((await call('POST', 'vida', '{}', { 'x-life': '' })).status).toBe(403);
}, 30_000);

it('once the phone tells each change, shows it right away and reads Google over it, also when Google does not answer', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  agendas = { [mail]: [event('a', 'Um'), event('b', 'Dois')] };
  const path = await phoneDatabase([mail], `
    await storage.saveEntry({ ...model.freshEntry('acordar', null, '2030-02-02', 'alarm'), title: 'Acordar', startTime: '07:00' });`);
  releaseStore(join(folder, 'fase.json')).save(4);
  await post('/google/cliente', client);
  await send(phoneCopy(path));
  await connect(mail);
  await reading.run();
  const line = '0'.repeat(32);
  const tell = async (from: number, to: number, changes: MirrorBatch['changes'], more: Partial<MirrorBatch> = {}) =>
    (await call('POST', 'espelho', JSON.stringify({ line, version: 24, from, to, last: true, changes, ...more } satisfies MirrorBatch))).body as { cursor?: number; error?: string };
  const state = async () => JSON.parse((await call('GET', 'vida')).text) as { version: string; phone: { live: boolean }; google?: { at?: number; problem?: string }; device?: object };
  const titles = async () => {
    const { entries } = JSON.parse((await call('POST', 'vida', JSON.stringify({ read: 'between', args: ['2030-01-01', '2030-12-31'] }))).text) as { entries: [string, string][] };
    const { bodies } = JSON.parse((await call('POST', 'vida', JSON.stringify({ bodies: entries.map(([id]) => id) }))).text) as { bodies: [string, string, { title: string }][] };
    return bodies.map(([,, { title }]) => title).sort();
  };
  const db = new DatabaseSync(path);
  const rows = mirrorTables.flatMap(table => (db.prepare(`SELECT * FROM ${table}`).all() as MirrorRow[]).map(row => [table, mirrored[table].map(column => row[column] as string), row] as MirrorBatch['changes'][number]));
  const alarm = rows.find(([table, [id]]) => table === 'entries' && id === 'acordar')![2]!;
  db.close();
  const named = (title: string) => ({ ...alarm, body: JSON.stringify({ ...JSON.parse(alarm.body as string) as object, title }) });

  expect(await tell(-1, -1, [], { last: false })).toEqual({ cursor: 0 });
  expect((await tell(0, 1, [], { version: 999 })).error).toContain('precisa ser atualizado');
  expect((await tell(0, 1, [['sqlite_master' as 'entries', ['x'], null]])).error).toContain('não conhece');
  // Half of it is not the phone's database yet: the page goes on with the copy.
  await tell(0, 1, rows.slice(0, 2), { last: false });
  expect((await state()).phone.live).toBe(false);
  const device = { zone: 'America/Sao_Paulo', preferences: {}, alarms: { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [] } };
  // Meanwhile Google changed, after the phone read it.
  changes = [event('b', 'Dois, mudado no Google', 'v2')];
  arrived = [];
  await tell(1, 50, rows.slice(2), { phone: device });
  await reading.run();
  expect(await state()).toMatchObject({ phone: { live: true }, device, google: { at: expect.any(Number) } });
  expect(await titles()).toEqual(['Acordar', 'Dois, mudado no Google', 'Um']);
  expect(arrived.filter(request => !request.startsWith('GET '))).toEqual([]);
  expect(await phaseNow(4)).toMatchObject({ state: 'checking', note: expect.stringContaining('https://life.teste') });

  // The same request again, with its answer lost, changes nothing.
  expect(await tell(1, 50, rows.slice(2))).toEqual({ cursor: 50 });
  failing = { [`${mail}/events`]: 599 };
  const before = (await state()).version;
  await tell(50, 51, [['entries', ['acordar'], named('Acordar mais cedo')]]);
  expect(await titles()).toEqual(['Acordar mais cedo', 'Dois, mudado no Google', 'Um']);
  await reading.run();
  expect(await state()).toMatchObject({ version: expect.not.stringMatching(before), google: { problem: expect.stringContaining('parou no meio') } });
  expect(await titles()).toEqual(['Acordar mais cedo', 'Dois, mudado no Google', 'Um']);
  failing = {};
  await tell(51, 52, [['entries', ['acordar'], null]]);
  await reading.run();
  expect(await titles()).toEqual(['Dois, mudado no Google', 'Um']);
  expect(readdirSync(join(folder, 'leitura')).filter(name => name.startsWith('espelho-'))).toHaveLength(1);
}, 40_000);

/** A daily series, and one of its days as Google keeps it apart. */
const series = { ...event('serie', 'Treino'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'],
  start: { dateTime: '2030-01-10T10:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2030-01-10T11:00:00-03:00', timeZone: 'America/Sao_Paulo' } };
const dayOf = (day: string, change: object) => ({ ...event(`serie_${day.replaceAll('-', '')}`, 'Treino'), recurringEventId: 'serie', iCalUID: 'serie@google.com',
  originalStartTime: { dateTime: `${day}T10:00:00-03:00`, timeZone: 'America/Sao_Paulo' }, ...change });
const now = Date.parse('2030-01-10');
/** What a database has of an agenda after reading these events from Google, in the tables that are compared. */
function databaseOf(...events: ReturnType<typeof event>[]) {
  const path = join(folder, `${readdirSync(folder).length}.db`);
  const db = new DatabaseSync(path);
  db.exec('BEGIN; CREATE TABLE google_sources (id TEXT); CREATE TABLE google_events (source_id TEXT, event_id TEXT, body TEXT); CREATE TABLE entries (id TEXT, body TEXT);');
  db.prepare('INSERT INTO google_sources VALUES (?)').run(mail);
  for (const item of events) db.prepare('INSERT INTO google_events VALUES (?, ?, ?)').run(mail, item.id, JSON.stringify(item));
  for (const entry of projectGoogleCalendar({ id: mail, timeZone: 'America/Sao_Paulo' }, events).entries) db.prepare('INSERT INTO entries VALUES (?, ?)').run(entry.id, JSON.stringify(entry));
  db.exec('COMMIT;');
  db.close();
  return path;
}

it('does not go back a step while the phone may not know that everything is its own again', async () => {
  const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, ['server/liberar.ts', ...args], { env: { ...process.env, LIFE_SERVER_DATA: folder } }).catch((error: { stderr: string }) => ({ stdout: error.stderr }))).stdout;
  mkdirSync(join(folder, 'central'));
  const db = new DatabaseSync(join(folder, 'central', 'life.db'));
  db.exec("CREATE TABLE sides (part TEXT, side TEXT, epoch INTEGER, known INTEGER); INSERT INTO sides VALUES ('life', 'server', 1, 1);");
  expect(await run('4', '--mesmo-assim')).toContain('ainda cuida de uma parte');
  db.exec("UPDATE sides SET side = 'phone', known = 0;");
  expect(await run('4')).toContain('ainda não confirmou');
  expect(await run('4', '--mesmo-assim')).toContain('Fase liberada: 4');
  db.exec('UPDATE sides SET known = 1;');
  db.close();
  expect(await run('3')).toContain('Fase liberada: 3');
});

it('ignores a forgotten cancellation only when the series shows the same days', () => {
  const compare = (forgotten: string) => compareDatabases(databaseOf(series, dayOf(forgotten, { status: 'cancelled' })), databaseOf(series), new Set(), now);
  // Before the series starts, nothing shows; in the middle of it, the cancelled day would come back.
  expect(compare('2030-01-02')).toMatchObject({ events: { forgotten: 1 }, entries: { same: 1, unexplained: 0 } });
  expect(compare('2030-01-12')).toMatchObject({ events: { forgotten: 1 }, entries: { same: 0, unexplained: 1 } });
});

it('counts what only one side has, unless Google changed it, and not the same moment kept in another zone', () => {
  const moved = dayOf('2030-01-12', { summary: 'Treino mudado' });
  // Late enough to be the next day in UTC, and with seconds, which keep the exact time as text.
  const late = { ...event('b', 'Tarde'), start: { dateTime: '2030-01-10T22:00:30-03:00' }, end: { dateTime: '2030-01-10T23:00:30-03:00' } };
  const events = [event('a', 'Cedo'), late, series, moved];
  const server = databaseOf(...events);
  const without = (...tables: string[]) => {
    const path = join(folder, 'sem.db');
    copyFileSync(server, path);
    const db = new DatabaseSync(path);
    for (const table of tables) db.exec(`DELETE FROM ${table}`);
    db.close();
    return path;
  };
  const missing = (total: number) => ({ explained: 0, unexplained: total });
  const empty = without('google_events', 'entries');
  expect(compareDatabases(server, empty, new Set(), now)).toMatchObject({ agendas: missing(0), events: missing(4), entries: missing(4), samples: expect.arrayContaining([`evento ${mail} a: só no celular`]) });
  // A day kept apart goes with the series Google deleted; and what is new in an agenda of the phone was created later.
  expect(compareDatabases(server, empty, new Set([`${mail} serie`]), now)).toMatchObject({ events: { explained: 2, unexplained: 2 }, entries: { explained: 2, unexplained: 2 } });
  expect(compareDatabases(empty, server, new Set(), now)).toMatchObject({ events: { explained: 4, unexplained: 0 }, entries: { explained: 4, unexplained: 0 } });
  // An agenda made for the server's own test is not his: it makes no difference on either side.
  for (const sides of [[server, empty], [empty, server]] as const) {
    expect(compareDatabases(...sides, new Set(), now, [mail])).toEqual({ agendas: { same: 0, ...missing(0) }, events: { same: 0, ...missing(0), forgotten: 0 }, entries: { same: 0, ...missing(0) }, samples: [] });
  }
  const none = without('google_sources', 'google_events', 'entries');
  const lost = compareDatabases(server, none, new Set(), now);
  expect(lost).toMatchObject({ agendas: missing(1), events: missing(4), entries: missing(4) });
  expect(describePhases(2, [], { accounts: [], running: false, last: { copy: '', at: now, ...lost } })[1].note).toContain('nenhum mudou depois da cópia e 9 diferenças');
  expect(compareDatabases(none, server, new Set(), now)).toMatchObject({ agendas: missing(1), events: missing(4), entries: missing(4) });

  // An older Life kept in UTC what Google sends without a zone. The days of a series depend on theirs.
  const inUtc = (when: { dateTime: string }) => ({ ...when, timeZone: 'UTC' });
  const older = databaseOf(...events.map(item => ({ ...item, start: inUtc(item.start), end: inUtc(item.end) })));
  const { entries, samples } = compareDatabases(older, server, new Set(), now);
  expect(entries).toEqual({ same: 3, explained: 0, unexplained: 1 });
  expect(samples.filter(sample => sample.startsWith('item '))).toEqual([expect.stringMatching(/startTime.*zone|zone.*startTime/)]);
});

/** The network of a process that may write: it goes to the Google of the test. */
const openNetwork = () => vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent(`const send = fetch;
  globalThis.fetch = (url, init) => send(String(url).replace('https://www.googleapis.com', process.env.LIFE_TEST_GOOGLE), init);`)}`);

it('tries writing in an agenda of its own, with an authorization that reaches no other, and takes it away when asked', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const ask = (action: string) => call('POST', 'fases/3', JSON.stringify({ action }));
  const release = releaseStore(join(folder, 'fase.json')).save;
  written.put(mail, { id: 'meu', summary: 'Compromisso dele', start: { date: '2035-03-10' }, end: { date: '2035-03-11' } });
  const his = JSON.stringify(written.event(mail, 'meu'));
  await send(phoneCopy());
  release(2);
  await post('/google/cliente', client);
  expect((await ask('Testar a escrita')).body.error).toContain('ainda não foi liberada');
  expect((await post('/google/teste', {})).status).toBe(404);
  expect((await call('GET', '/google')).text).not.toContain('Agendas de teste');
  release(3);
  expect(await phaseNow(3)).toMatchObject({ state: 'ready', note: expect.stringContaining(mail), actions: [{ kind: 'open', label: 'Autorizar no Google', url: 'https://life.teste/google' }] });
  expect((await ask('Testar a escrita')).body.error).toContain('Autorize primeiro');

  // An access that also reaches his agendas is not kept, and neither is the one of another account.
  granted = `${scopes.test} https://www.googleapis.com/auth/calendar.events`;
  expect((await connect(mail, mail, 'test')).text).toContain('não foi só a das agendas de teste');
  granted = scopes.test;
  expect((await connect(mail, other, 'test')).text).toContain('outra conta');
  expect((await phaseNow(3)).actions).toMatchObject([{ label: 'Autorizar no Google' }]);
  expect((await connect(mail, mail, 'test')).text).toContain('Agendas de teste autorizadas');
  expect((await call('GET', '/google')).text).toContain(`Renovar ${mail}`);
  expect(await phaseNow(3)).toMatchObject({ state: 'ready', actions: [{ kind: 'server', label: 'Testar a escrita', confirm: expect.stringContaining('não são tocadas') }] });
  expect((await ask('Outra coisa')).status).toBe(400);
  expect(written.requests).toEqual([]);

  openNetwork();
  expect((await ask('Testar a escrita')).status).toBe(200);
  expect((await phaseNow(3)).state).toBe('running');
  expect((await ask('Apagar as agendas de teste')).body.error).toContain('está rodando');
  await writing.run();
  const { last } = writing.state();
  expect(last!.cases.filter(item => item.problem)).toEqual([]);
  const total = last!.cases.length;
  expect(total).toBeGreaterThan(20);
  expect(await phaseNow(3)).toMatchObject({ state: 'checking', note: expect.stringMatching(new RegExp(`${total} de ${total} certos\\.$`)), actions: [{ label: 'Testar de novo' }, { label: 'Apagar as agendas de teste' }] });
  const agendas = testAgendas(join(folder, 'teste')).all();
  const [agenda, second] = agendas;
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  expect(written.shows(agenda, today, '2035-01-01')).toEqual([`${today} 00:00 Teste do servidor: ${total} de ${total} certos`]);
  // Nothing of his was read or changed, and nobody was told anything.
  expect(written.requests.map(item => item.path).filter(path => !agendas.some(id => path.includes(id)) && path !== '/colors')).toEqual(['/calendars', '/calendars']);
  expect(JSON.stringify(written.event(mail, 'meu'))).toBe(his);
  expect(written.emails).toEqual([]);

  // Stopped halfway, what it had said before is still there; and the agenda is the same one.
  const back = written.fail({ status: 500, reason: 'backendError' }, item => item.path.endsWith('/events'));
  await writing.run();
  back();
  expect(await phaseNow(3)).toMatchObject({ state: 'failed', note: expect.stringMatching(/^O teste parou no meio.*certos\.$/) });
  expect((await ask('Apagar as agendas de teste')).status).toBe(200);
  expect(written.requests.filter(item => item.method === 'POST' && item.path === '/calendars')).toHaveLength(2);
  for (const id of agendas) expect(() => written.calendar(id)).toThrow();
  expect(await phaseNow(3)).toMatchObject({ state: 'checking', actions: [{ label: 'Testar de novo' }] });
  // It is still known as one that was never his.
  expect(testAgendas(join(folder, 'teste')).all()).toEqual([agenda, second]);
}, 60_000);

it('says which case went wrong, and is done once the next step is released', () => {
  const last = { at: now, cases: [{ name: 'Criar um compromisso' }, { name: 'Encerrar a série', problem: 'Esperado: nada.' }] };
  const state = { email: mail, allowed: true, agenda: true, last };
  const phase = (released: number, change = {}) => describePhases(released, [], undefined, '', { ...state, ...change })[2];
  expect(phase(3)).toMatchObject({ state: 'failed', note: expect.stringContaining('1 de 2 certos. Não deu certo: “Encerrar a série”.') });
  expect(phase(3, { done: '7 de 22' })).toMatchObject({ state: 'running', note: 'Testando no Google: 7 de 22.', actions: [] });
  const right = { last: { at: now, cases: last.cases.slice(0, 1) } };
  expect(phase(4, right).state).toBe('done');
  // The authorization ended with the agenda still there: only with another can it be deleted.
  expect(phase(4, { ...right, allowed: false }).actions).toMatchObject([{ kind: 'open' }]);
  expect(phase(4, { ...right, allowed: false, agenda: false }).note).toMatch(/certos\.$/);
});

it('keeps the test inside its own agendas, without inviting anyone real nor telling anyone', async () => {
  const reached: string[] = [];
  const inside = onlyInAgendas(async (input, init) => { reached.push(`${init?.method ?? 'GET'} ${String(input)}`); return Response.json({ id: 'teste' }); }, ['teste@group', 'outra@group']);
  const root = 'https://www.googleapis.com/calendar/v3';
  const mine = `${root}/calendars/teste%40group/events`;
  const quiet = { method: 'PATCH', body: '{"summary":"Outro"}' };
  const refused: [string, RequestInit?][] = [
    [`${root}/calendars/eu%40exemplo.com/events`], [`${root}/calendars/primary/events/a?sendUpdates=none`, quiet], [`${mine}/../../eu%40exemplo.com/events`], [`${mine}s/a`],
    [`${root}/calendars/teste%40group?sendUpdates=none`, { method: 'DELETE' }], [`${mine}/a/move?destination=primary&sendUpdates=none`, { method: 'POST' }], [`${root}/users/me/calendarList?sendUpdates=none`, quiet],
    [`https://outro.site/calendar/v3/calendars/teste%40group/events`], [`${mine}/a?sendUpdates=all`, quiet], [`${mine}/a`, quiet], [`${mine}/a?sendUpdates=none`, { ...quiet, body: '{"attendees":[{"email":"ana@example.com"},{"email":"gente@exemplo.com"}]}' }],
    [`${mine}/a?sendUpdates=all`, { ...quiet, body: '{"attendees":[{"email":"ana@example.com"}]}' }], [`${mine}/a/move?destination=outra%40group`, { method: 'POST' }],
  ];
  for (const [url, init] of refused) await expect(inside(url, init), url).rejects.toThrow('Neste teste');
  expect(reached).toEqual([]);
  await inside(`${mine}/a?sendUpdates=none`, quiet);
  await inside(`${mine}/a?sendUpdates=none`, { ...quiet, body: '{"attendees":[{"email":"ana@example.com"}]}' });
  await inside(`${mine}/a/move?destination=outra%40group&sendUpdates=none`, { method: 'POST' });
  expect(await (await inside(`${root}/users/me/calendarList?showHidden=true`)).json()).toEqual({ items: Array(2).fill({ id: 'teste', accessRole: 'owner' }) });
  expect(reached).toEqual([...Array(2).fill(`PATCH ${mine}/a?sendUpdates=none`), `POST ${mine}/a/move?destination=outra%40group&sendUpdates=none`, ...['teste', 'outra'].map(id => `GET ${root}/calendars/${id}%40group`)]);
});

it('runs one action at a time on the phone, whichever screen asks, and keeps its failure until the next one', async () => {
  const seen: unknown[] = [];
  const stop = watchPhaseRun(() => seen.push(currentPhaseRun()));
  let fail!: (reason: Error) => void;
  const copy = vi.fn(async (say: (label: string) => void) => { say('Enviando 40%'); await new Promise((_, reject) => { fail = reject; }); });
  const first = runPhaseAction(1, copy);
  await runPhaseAction(1, copy);
  expect(copy).toHaveBeenCalledTimes(1);
  expect(currentPhaseRun()).toEqual({ busy: { phase: 1, label: 'Enviando 40%' } });
  fail(new Error('O servidor caiu.'));
  await first;
  expect(currentPhaseRun()).toEqual({ problem: 'O servidor caiu.' });
  await runPhaseAction(2, async () => undefined);
  stop();
  expect(seen).toEqual([{ busy: { phase: 1, label: 'Preparando…' } }, { busy: { phase: 1, label: 'Enviando 40%' } }, { problem: 'O servidor caiu.' }, { busy: { phase: 2, label: 'Preparando…' } }, {}]);
});
