import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Attachment, ChatMessage } from '../core/assistant/history';
import { keyMarks } from '../core/protocol/openRouterPassage';
import { createLifeServer } from '../server/app';
import { attachmentStore } from '../server/attachments';
import type { GoogleAccess } from '../server/google';
import { keptLife } from '../server/keptLife';
import { openRouterPassage } from '../server/openRouter';
import { panelPassage } from '../server/panel';
import { fakeAndroid } from './support/fakeAndroid';
import { FakeGoogle } from './support/fakeGoogle';
import { calls, type FakeOpenRouter, fakeOpenRouter, words } from './support/fakeOpenRouter';
import { newPhone, phone } from './support/phoneHere';

vi.mock('expo', async () => (await import('./support/phoneHere')).expo);
vi.mock('react-native', async () => (await import('./support/phoneHere')).reactNative);
vi.mock('expo-crypto', async () => (await import('./support/phoneHere')).expoCrypto);
vi.mock('expo-secure-store', async () => (await import('./support/phoneHere')).expoSecureStore);
vi.mock('expo-sqlite', async () => (await import('./support/phoneHere')).expoSqlite);
vi.mock('expo-file-system', async () => (await import('./support/phoneHere')).expoFileSystem);
vi.mock('expo/fetch', async () => (await import('./support/phoneHere')).expoFetch);
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: async () => undefined }));

/** The Assistant on the computer, with the real server between the page, the phone and an OpenRouter that costs nothing. */

const me = 'eu@exemplo.com';
const good = { chat: 'sk-or-v1-chave-de-teste-do-chat', management: 'sk-or-v1-chave-de-teste-do-saldo' };
const scope = { profile: 'perfil', account: 'openrouter' };
const address = 'https://life.teste/';
let folder: string;
let google: FakeGoogle;
let overHttp: Server;
let server: Server;
let life: ReturnType<typeof keptLife>;
let openRouter: FakeOpenRouter;
let files: ReturnType<typeof attachmentStore>;
let released: number;
/** The Air Domo panel, and what it was asked. */
let panel: Server;
let panelAsked: string[];
let clock: number;
let kept: Map<string, string>;
const listen = async (target: Server) => { await new Promise<void>(resolve => { target.listen(0, '127.0.0.1', resolve); }); return (target.address() as AddressInfo).port; };
const keysFile = () => join(folder, 'openrouter.json');

type Init = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal | null };
/** Asks the server as a browser does, with the answer as it arrives. */
const ask = (path: string, { method = 'GET', headers = { 'x-life': '1' }, body, signal }: Init = {}) => new Promise<IncomingMessage>((resolve, reject) => {
  request({ port: phone.port, host: '127.0.0.1', method, path, signal: signal ?? undefined, headers: { ...headers, host: 'life.teste', 'x-forwarded-for': '100.64.0.7' } }, resolve).on('error', reject).end(body);
});
const textOf = async (answer: IncomingMessage) => { let text = ''; for await (const piece of answer) text += piece; return text; };
async function fromPage(path: string, init: Init) {
  const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
  const answer = await ask(path, { ...init, body });
  return new Response(Readable.toWeb(answer) as ReadableStream, { status: answer.statusCode, headers: Object.entries(answer.headers) as [string, string][] });
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-assistente-'));
  newPhone(join(folder, 'celular'));
  phone.store.set('life.local.account.v1', JSON.stringify({ id: scope.profile, name: 'Perfil de teste', email: me, salt: '', verifier: '', biometric: false, rounds: 1 }));
  phone.store.set('life.air-domo.address.v1', address);
  phone.alarms = fakeAndroid().native;
  google = new FakeGoogle({ id: me, summary: 'Pessoal' });
  overHttp = createServer((asked, response) => void (async () => {
    let body = '';
    for await (const piece of asked) body += piece;
    const answer = await google.fetch(`https://www.googleapis.com${asked.url}`, { method: asked.method, body: body || undefined, headers: { Authorization: asked.headers.authorization! } });
    response.writeHead(answer.status).end(await answer.text());
  })().catch(() => response.destroy()));
  vi.stubEnv('LIFE_TEST_GOOGLE', `http://127.0.0.1:${await listen(overHttp)}`);
  vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent(`const send = fetch;
    globalThis.fetch = (url, init) => send(String(url).replace('https://www.googleapis.com', process.env.LIFE_TEST_GOOGLE), init);`)}`);
  openRouter = await fakeOpenRouter(good);
  released = 5;
  clock = Date.now();
  const access = { connected: () => [me], until: () => undefined, current: async (email: string) => ({ email, accessToken: `teste:${email}:servidor` }), forget: () => undefined } as unknown as GoogleAccess;
  mkdirSync(join(folder, 'central'));
  life = keptLife(join(folder, 'central'), access, 50);
  files = attachmentStore(join(folder, 'central', 'anexos'), () => clock);
  panelAsked = [];
  panel = createServer((asked, response) => void textOf(asked).then(body => {
    panelAsked.push(`${asked.method} ${asked.url} ${asked.headers['x-painel']} ${body}`);
    response.writeHead(body.includes('"HMNAO"') ? 400 : 200, { 'content-type': 'application/json' }).end(body.includes('"HMNAO"') ? '{"error":"Reserva desconhecida."}' : '{"ok":true}');
  }));
  server = createLifeServer({ released: () => released, hosts: ['life.teste'], devices: ['100.64.0.7'], google: access, life, openRouter: openRouterPassage(keysFile(), openRouter.url), attachments: files, panel: panelPassage(`http://127.0.0.1:${await listen(panel)}`), web: () => undefined,
    copies: {} as never, reading: {} as never, writing: {} as never, mirror: { fallBehind: () => undefined } as never, view: { state: async () => undefined } as never });
  phone.port = await listen(server);
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('location', { origin: 'https://life.teste' });
  vi.stubGlobal('requestAnimationFrame', (then: () => void) => setTimeout(then, 0));
  vi.stubGlobal('cancelAnimationFrame', (frame: NodeJS.Timeout) => clearTimeout(frame));
  const outside = globalThis.fetch;
  vi.stubGlobal('fetch', (url: unknown, init: RequestInit = {}) => /^(\/|https:\/\/life\.teste\/api\/painel\/)/.test(String(url)) ? fromPage(String(url).replace('https://life.teste', ''), init as Init) : String(url).startsWith('http://127.0.0.1:') ? outside(String(url), init) : google.fetch(url, init));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await life.close();
  server.closeAllConnections();
  await Promise.all([openRouter.close(), ...[server, overHttp, panel].map(item => new Promise(resolve => item.close(resolve)))]);
  rmSync(folder, { recursive: true, force: true });
});

const googleParts = ['sync', 'eventActions', 'seriesFirst', 'peopleSearch'].map(name => `../core/googleCalendar/${name}`);
/** The phone, with all of its Life left with the server. */
async function openPhone() {
  vi.resetModules();
  vi.doMock('expo', async () => (await import('./support/phoneHere')).expo);
  for (const path of ['../core/storage', ...googleParts]) vi.doUnmock(path);
  await import('../src/phone/device');
  const [storage, sync, exchange, sending, limits, settings, lookups] = [await import('../core/storage'), await import('../core/googleCalendar/sync'), await import('../src/lifeServer/exchange'), await import('../src/lifeServer/attachmentExchange'),
    await import('../core/assistant/limits'), await import('../core/assistant/settings'), await import('../core/assistant/readPreference')];
  const passing = await import('../src/lifeServer/passing');
  await storage.connectGoogleAccount(me);
  await storage.setGoogleWritePermission(me, true);
  await sync.syncGoogleCalendars();
  await life.connected();
  await exchange.passParts([me]);
  return { storage, limits, settings, lookups, talk: () => exchange.talk(address), /** Its files and the ones of the server. */ files: () => sending.exchangeAttachments(address), passing };
}
/** The page, as the build puts it together. */
async function openPage() {
  vi.resetModules();
  vi.doMock('expo', () => import('../web/phone/expo'));
  vi.doMock('../core/storage', () => import('../web/storage'));
  for (const path of googleParts) vi.doMock(path, () => import('../web/google'));
  await import('../web/device');
  const [page, storage, keys, limits, settings, lookups, turn, approve, history, { device }] = [await import('../web/life'), await import('../web/storage'), await import('../core/assistant/keys'), await import('../core/assistant/limits'),
    await import('../core/assistant/settings'), await import('../core/assistant/readPreference'), await import('../core/assistant/turn'), await import('../core/assistant/approveAction'), await import('../core/assistant/history'), await import('../core/device')];
  await page.reload();
  /** Sends a message and waits for the whole answer, as the screen does; `job` stops it. */
  async function say(text: string, attachments: Attachment[] = [], job = new AbortController(), seen: (text: string) => void = () => undefined) {
    const sent = await storage.startChatTurn(scope, { role: 'user', text, attachments });
    await turn.answerTurn(scope, sent, job, { reply: reply => seen(reply.text), stage: () => undefined });
    return answers(await storage.readChatPage(scope))[0];
  }
  return { page, storage, keys, limits, settings, lookups, say, device, approve, history, titles: async () => (await storage.loadEntriesBetween('0001-01-01', '9999-12-31', 0)).map(({ title }) => title).sort() };
}
const answers = ({ messages }: { messages: ChatMessage[] }) => messages.flatMap(message => message.role === 'assistant' ? [message] : []);
const until = (check: () => unknown) => vi.waitFor(async () => { if (!await check()) throw new Error('Ainda não.'); }, { timeout: 10_000, interval: 20 });
const photo = (id: number, size = 3000): { attachment: Attachment; bytes: Uint8Array<ArrayBuffer> } => ({
  attachment: { key: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}.jpg`, name: `Foto ${id}.jpg`, mime: 'image/jpeg', kind: 'image', size }, bytes: new Uint8Array(size).fill(id) });

it('guarda a chave só no servidor, usa em cada pedido e não a devolve nem anota', async () => {
  await openPhone();
  const pc = await openPage();
  const noted = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(await pc.keys.readApiKey(scope.profile)).toBeNull();
  await expect(pc.keys.saveApiKey(scope.profile, 'sk-or-v1-chave-errada-de-teste')).rejects.toThrow('O OpenRouter recusou a chave');
  expect(existsSync(keysFile())).toBe(false);

  expect(await pc.keys.saveApiKey(scope.profile, ` ${good.chat} `)).toMatchObject({ remaining: 9 });
  expect(statSync(keysFile()).mode & 0o777).toBe(0o600);
  expect(await pc.keys.readApiKey(scope.profile)).toBe(keyMarks.chat);
  await expect(pc.keys.saveManagementKey(scope.profile, good.chat)).rejects.toThrow('Essa não é uma chave de gerenciamento');
  await pc.keys.saveManagementKey(scope.profile, good.management);
  expect(await pc.keys.fetchCredits((await pc.keys.readManagementKey(scope.profile))!)).toMatchObject({ remaining: 15 });
  expect(await pc.keys.fetchKeyInfo(keyMarks.chat)).toMatchObject({ label: 'chave de teste' });
  expect(openRouter.asked.at(-1)!.key).toBe(good.chat);
  expect(JSON.parse(await textOf(await ask('/api/openrouter/chaves')))).toEqual({ chat: true, management: true });

  await pc.keys.removeManagementKey(scope.profile);
  await pc.keys.removeApiKey(scope.profile);
  expect(readFileSync(keysFile(), 'utf8')).toBe('{}');
  await expect(pc.keys.fetchKeyInfo(keyMarks.chat)).rejects.toThrow('Não consegui falar com o OpenRouter');
  expect([...kept.values()].join() + JSON.stringify(noted.mock.calls)).not.toContain('sk-or');
  noted.mockRestore();
});

it('só passa ao OpenRouter o que o Life usa, e a resposta vem em partes até a pessoa parar', async () => {
  await openPhone();
  openRouterPassage(keysFile()).keep('chat', good.chat);
  const chat = (more: Init = {}) => ask('/api/openrouter/chat/completions', { method: 'POST', body: '{"messages":[]}', headers: { 'x-life': '1', authorization: `Bearer ${keyMarks.chat}` }, ...more });
  const refused = async (answer: Promise<IncomingMessage>) => { const { statusCode } = await answer; return statusCode; };
  expect(await Promise.all([refused(ask('/api/openrouter/leva')), refused(ask('/api/openrouter/keys')), refused(ask('/api/openrouter/chat/completions')), refused(ask('/api/openrouter/models?tudo=1')), refused(ask('/api/openrouter/../vida')),
    refused(chat({ headers: { authorization: `Bearer ${keyMarks.chat}` } })), refused(chat({ headers: { 'x-life': '1', authorization: 'Bearer sk-or-v1-outra-chave-qualquer' } }))])).toEqual([400, 400, 400, 400, 200, 403, 400]);
  expect(openRouter.asked).toEqual([]);

  let go!: () => void;
  openRouter.answers.push([words('Uma parte'), () => new Promise<void>(resolve => { go = resolve; }), words(' e outra')]);
  const answer = await chat();
  const parts = answer[Symbol.asyncIterator]();
  expect(String((await parts.next()).value)).toContain('Uma parte');
  go();
  expect(String((await parts.next()).value)).toContain(' e outra');

  openRouter.answers.push([words('Longa'), () => new Promise(() => undefined)]);
  const stop = new AbortController();
  const cut = await chat({ signal: stop.signal });
  cut.on('error', () => undefined);
  await cut[Symbol.asyncIterator]().next();
  stop.abort();
  await until(() => openRouter.asked.at(-1)!.closed);

  released = 4;
  expect(await refused(chat())).toBe(400);
  expect(await refused(ask('/api/anexos'))).toBe(400);
});

it('uma conversa só: a do celular aparece no computador, e o que se aprova aqui chega ao Google e ao celular, com Desfazer', async () => {
  const cell = await openPhone();
  const first = await cell.storage.startChatTurn(scope, { role: 'user', text: 'Oi do celular', attachments: [] });
  await cell.storage.updateChatReply(scope, { ...first.pending, status: 'complete', text: 'Oi!' });
  await cell.talk();

  const pc = await openPage();
  expect(pc.page.lifeNow().data!.state.device!.profile).toBe(scope.profile);
  expect((await pc.storage.readChatPage(scope)).messages.map(({ text }) => text)).toEqual(['Oi!', 'Oi do celular']);
  openRouterPassage(keysFile()).keep('chat', good.chat);
  openRouter.answers.push(calls('create_events', { items: [{ title: 'Dentista', startDay: '2035-03-05', startTime: '09:00', endTime: '10:00', calendar: 'Pessoal' }] }));
  const proposed = await pc.say('Marque o dentista');
  expect(proposed).toMatchObject({ status: 'complete', text: expect.stringContaining('Preparei a proposta') as string, batch: { state: 'pending' }, cost: { total: 0.02 } });
  expect(JSON.stringify(openRouter.asked[0].body!.messages)).toContain('Oi do celular');
  expect(await pc.titles()).toEqual([]);

  await pc.storage.resolveAssistantBatch(scope, proposed.id, [0]);
  await until(() => google.shows(me, '2035-03-01', '2035-03-10').length === 1);
  await expect(pc.storage.resolveAssistantBatch(scope, proposed.id, [0])).rejects.toThrow();
  expect(await pc.titles()).toEqual(['Dentista']);

  openRouter.answers.push(calls('create_alarms', { items: [{ title: 'Remédio', startTime: '08:00', weekdays: [1] }] }));
  const alarm = await pc.say('Um despertador para o remédio');
  await pc.storage.resolveAssistantBatch(scope, alarm.id, [0]);
  await cell.talk();
  const alarms = async () => (await cell.storage.loadStandaloneAlarms()).map(({ title }) => title);
  expect(await alarms()).toEqual(['Remédio']);
  expect(answers(await cell.storage.readChatPage(scope)).map(({ text }) => text)).toEqual([alarm.text, proposed.text, 'Oi!']);
  expect((await cell.storage.assistantCostRecord(scope)).map(({ total }) => total)).toEqual([0.02, 0.02]);

  expect(await pc.storage.undoApproval(scope, alarm.id)).toMatchObject({ batch: { result: expect.stringContaining('Desfeito') as string } });
  await cell.talk();
  expect(await alarms()).toEqual([]);
});

it('parada no meio, a resposta fica para tentar de novo; escrita no outro aparelho, só se acompanha', async () => {
  const cell = await openPhone();
  const pc = await openPage();
  openRouterPassage(keysFile()).keep('chat', good.chat);
  openRouter.answers.push([words('Começo'), () => new Promise(() => undefined)]);
  const job = new AbortController();
  const stopped = await pc.say('Conte uma história', [], job, text => { if (text) job.abort(); });
  expect(stopped).toMatchObject({ status: 'error', error: 'Resposta interrompida. Você pode continuar a conversa.' });
  expect(pc.history.canAskAgain(stopped)).toBe(true);

  // Another page of the computer sees it going on, and cannot ask it again while it is.
  const other = { ...scope, tab: 'outra' };
  await pc.storage.startChatTurn(other, { role: 'user', text: 'De outra página', attachments: [] });
  const [beside] = answers(await pc.storage.readChatPage(scope));
  expect([pc.history.answeredElsewhere(beside), pc.history.canAskAgain(beside, other.tab)]).toEqual([true, true]);
  await expect(pc.storage.restartChatTurn(scope, beside.id)).rejects.toThrow('já foi respondida');
  await pc.storage.restartChatTurn(other, beside.id);

  await cell.talk();
  await cell.storage.startChatTurn(scope, { role: 'user', text: 'Do celular', attachments: [] });
  await cell.talk();
  const [there] = answers(await pc.storage.readChatPage(scope));
  expect([pc.history.answeredElsewhere(there), pc.history.canAskAgain(there)]).toEqual([true, false]);
});

it('modelo, retenção, consulta e limites de gasto valem nos dois, cada escolha por si', async () => {
  phone.store.set(`life.openrouter.settings.v1.${scope.profile}`, JSON.stringify({ chat: { id: 'anthropic/claude-opus-5.5', effort: 'low' }, compaction: { id: 'openai/gpt-6-luna', effort: 'low' }, zdr: false }));
  phone.store.set(`life.assistant.limits.v1.${scope.profile}`, JSON.stringify({ session: { usd: 3, resetAt: 0 }, week: { usd: 20, resetAt: 5 } }));
  phone.store.set('life.assistant.reads-agenda.v1', 'off');
  const cell = await openPhone();
  const before = await cell.settings.readSettings(scope.profile);
  expect(before).toMatchObject({ chat: { id: 'anthropic/claude-opus-5.5' }, zdr: false });
  const pc = await openPage();
  expect(await pc.settings.readSettings(scope.profile)).toEqual(before);
  const limits = await pc.limits.readLimits(scope.profile);
  expect([limits, await pc.lookups.readAssistantLookups(scope.profile)]).toEqual([{ session: { usd: 3, resetAt: 0 }, week: { usd: 20, resetAt: 5 } }, false]);

  // Each side changes one thing before hearing of the other's.
  await pc.limits.saveLimits(scope.profile, { ...limits, session: { usd: 0.5, resetAt: 0 } }, limits);
  await pc.lookups.saveAssistantLookups(scope.profile, true);
  await cell.limits.saveLimits(scope.profile, { ...limits, week: { usd: 7, resetAt: 0 } }, limits);
  await cell.settings.saveSettings(scope.profile, { ...before, zdr: true }, before);
  await cell.talk();
  for (const side of [cell, pc]) {
    expect(await side.limits.readLimits(scope.profile)).toEqual({ session: { usd: 0.5, resetAt: 0 }, week: { usd: 7, resetAt: 0 } });
    expect(await side.settings.readSettings(scope.profile)).toEqual({ ...before, zdr: true });
    expect(await side.lookups.readAssistantLookups(scope.profile)).toBe(true);
  }
});

it('a decoração que sai do faturamento pelo computador chega ao painel pelo servidor, que não passa mais nada a ele', async () => {
  await openPage();
  const [{ readPanelAddress }, { cancelDecoration }] = [await import('../core/airDomo/address'), await import('../core/airDomo/panelApi')];
  await cancelDecoration(await readPanelAddress(), { code: 'HMANA', counted: false });
  expect(panelAsked).toEqual(['POST /api/money/decoration 1 {"code":"HMANA","counted":false,"cancelled":true}']);
  await expect(cancelDecoration(await readPanelAddress(), { code: 'HMNAO', counted: false })).rejects.toThrow('Reserva desconhecida.');
  const tried = async (path: string, init: Init) => (await ask(`/api/painel/${path}`, init)).statusCode;
  const headers = { 'x-painel': '1' };
  expect([await tried('api/prices', { method: 'POST', headers, body: '{}' }), await tried('api/money/decoration', { headers }), await tried('api/money/decoration', { method: 'POST', headers: {}, body: '{}' })]).toEqual([404, 404, 403]);
  released = 4;
  expect(await tried('api/money/decoration', { method: 'POST', headers, body: '{}' })).toBe(400);
  expect(panelAsked).toHaveLength(2);
});

it('as fotos vão e vêm entre os dois, vão ao modelo, e saem dos dois com a conversa', async () => {
  const cell = await openPhone();
  const [here, there] = [photo(1), photo(2, 4000)];
  const onPhone = (key: string) => join(phone.folder, 'assistant-attachments', key);
  mkdirSync(join(phone.folder, 'assistant-attachments'));
  writeFileSync(onPhone(here.attachment.key), here.bytes);
  const { pending } = await cell.storage.startChatTurn(scope, { role: 'user', text: 'Veja', attachments: [here.attachment] });
  await cell.storage.updateChatReply(scope, { ...pending, status: 'complete', text: 'Vi.' });
  await cell.files();
  await cell.talk();
  expect(files.list()).toEqual([here.attachment.key]);

  const pc = await openPage();
  openRouterPassage(keysFile()).keep('chat', good.chat);
  const put = (key: string, body: Uint8Array) => ask(`/api/anexos/${key}`, { method: 'PUT', body });
  expect((await put(there.attachment.key, there.bytes)).statusCode).toBe(200);
  await pc.say('E esta?', [there.attachment]);
  const said = JSON.stringify(openRouter.asked.at(-1)!.body!.messages);
  for (const { bytes } of [here, there]) expect(said).toContain(`data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`);

  // The browser asks for the photo itself, and only for this page.
  const image = await ask(`/api/anexos/${here.attachment.key}`, { headers: { 'sec-fetch-site': 'same-origin' } });
  expect(image.headers).toMatchObject({ 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' });
  expect(await Promise.all([ask(`/api/anexos/${here.attachment.key}`, { headers: { 'sec-fetch-site': 'cross-site' } }), put('..%2Festado.json', here.bytes), put('foto.html', here.bytes), put(photo(3).attachment.key, new Uint8Array(3_000_000))]
    .map(async answer => (await answer).statusCode))).toEqual([403, 400, 400, 400]);

  // Out of the draft of another page, what a message already took stays.
  expect((await ask(`/api/anexos/${there.attachment.key}`, { method: 'DELETE' })).statusCode).toBe(200);
  await cell.talk();
  await cell.files();
  expect(readFileSync(onPhone(there.attachment.key))).toEqual(Buffer.from(there.bytes));

  const tidy = async () => files.tidy(new Set(await life.attachments()));
  files.keep(photo(4).attachment.key, photo(4).bytes);
  await tidy();
  expect(files.list()).toHaveLength(3);
  // Deleted on the phone, the conversation takes its files from the server; one still being written with stays for a while.
  await cell.storage.clearAssistantChat(scope);
  await cell.talk();
  await tidy();
  expect(files.list()).toEqual([photo(4).attachment.key]);
  await cell.files();
  expect([here, there].map(({ attachment }) => existsSync(onPhone(attachment.key)))).toEqual([false, false]);
  clock += 31 * 24 * 60 * 60_000;
  await tidy();
  expect(files.list()).toEqual([]);

  // With everything brought back, the photos of what was just said on the computer come along.
  const last = photo(5);
  await put(last.attachment.key, last.bytes);
  await pc.say('E a última?', [last.attachment]);
  await cell.passing.bringAllBack(() => undefined);
  expect(readFileSync(onPhone(last.attachment.key))).toEqual(Buffer.from(last.bytes));
});
