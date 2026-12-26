import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { ExchangeRequest } from '../core/protocol/exchangeFormat.ts';
import type { MirrorBatch } from '../core/protocol/mirrorFormat.ts';
import type { ActionRequest } from '../core/protocol/pageActions.ts';
import { dataFolder, readConfig } from './config.ts';
import { releaseStore } from './phases.ts';
import { liveFile } from './reading.ts';

/**
 * node server/publicar.ts: puts the server of this commit in a folder of its own, tries it there with made-up data and only then
 * leaves it in the place of the one in use. The server never runs from the repository: a change made there, or half of one, does not
 * reach it. If the new one does not answer, the one before comes back.
 */
const repository = fileURLToPath(new URL('..', import.meta.url));
const home = join(homedir(), '.local/opt/life-servidor');
const versions = join(home, 'versoes');
const inUse = join(home, 'atual');
const service = 'life-servidor';
const kept = 3;

const run = (command: string, ...args: string[]) => execFileSync(command, args, { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1e9 }).trim();
const systemd = (action: string) => run('systemctl', '--user', action, service);

function prepare(folder: string) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  run('npm', 'run', '--silent', 'web', '--', '--logLevel', 'error');
  const archive = `${folder}.tar`;
  run('git', 'archive', '--output', archive, 'HEAD', 'server', 'core');
  run('tar', '-xf', archive, '-C', folder);
  rmSync(archive);
  cpSync(join(repository, 'web/dist'), join(folder, 'web/dist'), { recursive: true });
  const wanted = ['core', 'server'].flatMap(part => Object.keys((JSON.parse(readFileSync(join(folder, part, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies));
  for (const name of new Set(wanted)) cpSync(join(repository, 'node_modules', name), join(folder, 'node_modules', name), { recursive: true, dereference: true });
}

type Where = { port: number; host: string; device: string };
/** Asks a server on this computer, as the private network brings the requests to it. */
const ask = ({ port, host, device }: Where, method: string, path: string, body?: unknown) => new Promise<{ status: number; text: string }>((done, fail) => {
  const asked = request({ port, method, path, timeout: 30_000, headers: { host, 'x-forwarded-for': device, 'x-life': '1' } }, response => {
    let text = '';
    response.setEncoding('utf8').on('data', (piece: string) => { text += piece; }).on('end', () => done({ status: response.statusCode!, text }));
  });
  asked.on('timeout', () => asked.destroy(new Error('O servidor demorou demais.'))).on('error', fail).end(body && JSON.stringify(body));
});
/** Asks until it gives what is expected; the last answer tells what went wrong. */
async function until(expected: (answer: { status: number; text: string }) => boolean, asking: () => ReturnType<typeof ask>, seconds = 60) {
  let last = 'sem resposta';
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(250)) {
    const answer = await asking().catch((error: NodeJS.ErrnoException) => { last = error.message || String(error.code); });
    if (answer && expected(answer)) return answer;
    if (answer) last = `${answer.status} ${answer.text.slice(0, 200)}`;
  }
  throw new Error(`O servidor não respondeu o que devia: ${last}`);
}

/**
 * Runs the version apart, with a phone that has one agenda: the page shows it and then, as if every step was released, changes it.
 * What nobody uses yet has to work too, for the day it is released. Gives the version of its database.
 */
async function tryOut(folder: string) {
  const data = mkdtempSync(join(tmpdir(), 'life-publicar-'));
  const where = { port: 4329, host: 'life.teste', device: '100.64.0.1' };
  writeFileSync(join(data, 'config.json'), JSON.stringify({ port: where.port, hosts: [where.host], devices: [where.device], mac: '' }));
  const { save: release } = releaseStore(join(data, 'fase.json'));
  release(4);
  const server = spawn(process.execPath, [join(folder, 'server/main.ts')], { cwd: data, stdio: 'inherit', env: { ...process.env, LIFE_SERVER_DATA: data, LIFE_SERVER_CONFIG: join(data, 'config.json') } });
  try {
    const line = '0'.repeat(32);
    const agenda = { id: 'teste', name: 'Agenda de teste', color: '#123456', mode: 'silent' };
    const phone: MirrorBatch = { line, version: 1, from: 0, to: 1, last: true, changes: [['calendars', ['teste'], { id: 'teste', body: JSON.stringify(agenda) }]] };
    const good = ({ status }: { status: number }) => status === 200;
    const showing = (name: string) => until(({ status, text }) => status === 200 && text.includes(name), () => ask(where, 'POST', '/api/vida', { read: 'overview' }));
    await until(good, () => ask(where, 'GET', '/api/fases'));
    await until(good, () => ask(where, 'POST', '/api/espelho', phone));
    await showing(agenda.name);
    await until(({ status, text }) => status === 200 && text.includes('<script'), () => ask(where, 'GET', '/'));
    release(5);
    const passed: ExchangeRequest = { ...phone, asked: [], sides: [{ part: 'life', side: 'server', epoch: 1 }], phone: { zone: 'America/Sao_Paulo', preferences: {}, alarms: { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [] } } };
    // As the phone does it: first it hears from the server, and only then something passes.
    const { line: own } = JSON.parse((await until(good, () => ask(where, 'POST', '/api/troca', { ...passed, sides: [] }))).text) as { line: string };
    await until(({ status, text }) => status === 200 && !text.includes('"apart"'), () => ask(where, 'POST', '/api/troca', { ...passed, from: 1, changes: [], seen: { line: own, cursor: 0 } }));
    await until(good, () => ask(where, 'POST', '/api/vida/saveCalendar', { id: 'mudar', args: [{ ...agenda, name: 'Agenda mudada' }] } satisfies ActionRequest));
    await showing('Agenda mudada');
    return databaseVersion(join(data, 'espelho', line, 'life.db'));
  } finally {
    const ended = new Promise(resolve => server.once('exit', resolve));
    if (server.exitCode === null) { server.kill(); await ended; }
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
function databaseVersion(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version; } finally { db.close(); }
}

/** The service itself comes with the version. */
function install(folder: string) {
  const [from, to] = [join(folder, 'server', `${service}.service`), join(homedir(), '.config/systemd/user', `${service}.service`)];
  if (existsSync(to) && readFileSync(to, 'utf8') === readFileSync(from, 'utf8')) return;
  mkdirSync(join(to, '..'), { recursive: true });
  cpSync(from, to);
  run('systemctl', '--user', 'daemon-reload');
  run('systemctl', '--user', 'enable', service);
}
function use(folder: string) {
  rmSync(`${inUse}.novo`, { force: true });
  symlinkSync(folder, `${inUse}.novo`);
  renameSync(`${inUse}.novo`, inUse);
}

/** Leaves the version in use. A newer database cannot be read by the version before: what there was is kept, to go back with it. */
async function activate(folder: string, newest: number) {
  const { port, hosts, devices } = readConfig();
  const before = existsSync(inUse) ? realpathSync(inUse) : undefined;
  const saved = join(home, 'bancos-antes');
  const older = (path: string) => existsSync(path) && databaseVersion(path) < newest;
  /** What the version before could no longer read: the phone's database as it tells it, and the server's own. */
  const changes = ['espelho', 'central'].filter(name => {
    const place = join(dataFolder, name);
    return existsSync(place) && ['.', ...readdirSync(place)].some(line => older(join(place, line, 'life.db')));
  });
  const answers = () => until(({ status }) => status === 200, () => ask({ port, host: hosts[0], device: devices[0] }, 'GET', '/api/fases'));
  let copied = false;
  // Stopped by hand, it still leaves a server running.
  const { promise: stopped, reject: stop } = Promise.withResolvers<never>();
  stopped.catch(() => undefined);
  const interrupt = () => stop(new Error('Publicação interrompida.'));
  process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
  try {
    if (changes.length) {
      systemd('stop');
      rmSync(saved, { recursive: true, force: true });
      for (const name of changes) cpSync(join(dataFolder, name), join(saved, name), { recursive: true, preserveTimestamps: true });
      copied = true;
    }
    use(folder);
    install(folder);
    systemd('restart');
    await Promise.race([answers(), stopped]);
  } catch (error) {
    if (!before) throw error;
    systemd('stop');
    if (copied) {
      for (const name of changes) { rmSync(join(dataFolder, name), { recursive: true }); cpSync(join(saved, name), join(dataFolder, name), { recursive: true, preserveTimestamps: true }); }
      // Made out of the phone's database, by the version that did not work: the next reading makes it again.
      const readings = join(dataFolder, 'leitura');
      if (existsSync(readings)) for (const name of readdirSync(readings)) if (name.startsWith('espelho-') || name === liveFile) rmSync(join(readings, name), { recursive: true });
    }
    use(before);
    install(before);
    systemd('restart');
    if (folder !== before) rmSync(folder, { recursive: true });
    await answers();
    throw new Error(`A versão nova não entrou em uso, e a anterior (${basename(before)}) voltou.`, { cause: error });
  } finally { process.off('SIGINT', interrupt).off('SIGTERM', interrupt); }
}

if (run('git', 'status', '--porcelain')) throw new Error('Há mudanças sem commit. O servidor só é publicado a partir de um commit.');
const commit = run('git', 'rev-parse', '--short=12', 'HEAD');
const folder = join(versions, commit);
if (!existsSync(folder)) {
  const preparing = join(home, 'preparando');
  prepare(preparing);
  mkdirSync(versions, { recursive: true });
  renameSync(preparing, folder);
}
let newest: number;
try { newest = await tryOut(folder); } catch (error) { if (!existsSync(inUse) || realpathSync(inUse) !== folder) rmSync(folder, { recursive: true }); throw error; }
if (process.argv.includes('--so-conferir')) console.log(`Versão ${commit} conferida, sem entrar em uso.`);
else {
  await activate(folder, newest);
  const old = readdirSync(versions).map(name => join(versions, name)).filter(path => path !== realpathSync(inUse)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const path of old.slice(kept - 1)) rmSync(path, { recursive: true });
  console.log(`Servidor na versão ${commit}.`);
}
