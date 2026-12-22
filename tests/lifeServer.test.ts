import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLifeServer } from '../server/app';
import { copiesStore, type SendToMac } from '../server/copies';
import { describePhases, releaseStore } from '../server/phases';
import { countedTables } from '../src/lifeServer/copyFormat';
import type { Phase } from '../src/lifeServer/phaseFormat';

const phone = '100.64.0.7';
let folder: string;
let server: ReturnType<typeof createLifeServer>;
let toMac: ReturnType<typeof vi.fn<SendToMac>>;
let copies: ReturnType<typeof copiesStore>;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-servidor-'));
  toMac = vi.fn<SendToMac>(async () => undefined);
  copies = copiesStore(join(folder, 'copias'), toMac);
  server = createLifeServer({ copies, released: releaseStore(join(folder, 'fase.json')).read, hosts: ['life.teste'], devices: [phone] });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  await copies.deliverPending();
  await new Promise(resolve => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

function call(method: string, path: string, body?: string | Uint8Array, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: { error?: string; id?: string; phases?: Phase[] } }>((resolve, reject) => {
    const sent = request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', method, path: `/api/${path}`,
      headers: { host: 'life.teste', 'x-forwarded-for': phone, 'x-life': '1', ...headers } }, async response => {
      let text = '';
      for await (const piece of response) text += piece;
      resolve({ status: response.statusCode!, body: JSON.parse(text) });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

function phoneCopy() {
  const path = join(folder, 'celular.db');
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  for (const table of countedTables) db.exec(`CREATE TABLE ${table} (id TEXT)`);
  db.exec("INSERT INTO entries VALUES ('a'), ('b'); INSERT INTO calendars VALUES ('casa'); PRAGMA user_version = 17;");
  db.close();
  const database = new Uint8Array(readFileSync(path));
  const photo = new Uint8Array([1, 2, 3]);
  const file = (name: string, bytes: Uint8Array) => ({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  const counts: Record<string, number> = { ...Object.fromEntries(countedTables.map(table => [table, 0])), entries: 2, calendars: 1 };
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
