import './loader.ts';
import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { DateTime } from 'luxon';
import { useAccounts } from './phone/expo.ts';
import { useDatabaseFolder } from './phone/sqlite.ts';
import { onlyInAgenda, testAgenda } from './testAgenda.ts';
import { type Cut, testCases } from './testCases.ts';
import { openTestLife, zone } from './testLife.ts';
import { resultFile, testAgendas, type TestOrder, type TestResult } from './writingTest.ts';

/**
 * One round of writing in Google with the Life's own code, in an agenda made for it. `writingTest.ts` starts it as a process of its
 * own, with a database of its own: nothing of the user's Life is here. The order comes through the input; each line that comes out
 * says how far it is.
 */
const { folder, credential, pause } = await json(process.stdin) as TestOrder;

const google = testAgenda(credential.accessToken);
const agendas = testAgendas(folder);
const before = agendas.current();
const id = before && await google.exists(before) ? before : await google.create();
// Noted at once: this is how it is found again, to be used or deleted.
agendas.use(id);
const wait = () => new Promise(resolve => setTimeout(resolve, pause));
// Google may take a moment to have a new one among the agendas of the account.
for (let time = 0; time < 10 && !await google.exists(id); time++) await wait();
// What the round before left there.
for (const { id: event, status, recurringEventId } of await google.kept(id)) if (status !== 'cancelled' && !recurringEventId) await google.drop(id, event);

const database = join(folder, 'banco');
rmSync(database, { recursive: true, force: true });
mkdirSync(database, { mode: 0o700 });
useDatabaseFolder(database);
useAccounts(async () => credential, async () => credential);

// What was asked and answered, for when a case goes wrong. It is all of the test agenda.
const requests = join(folder, 'pedidos.txt');
writeFileSync(requests, '', { mode: 0o600 });
const noted = (fetcher: typeof fetch): typeof fetch => async (input, init) => {
  const response = await fetcher(input, init);
  const { pathname, searchParams } = new URL(String(input));
  searchParams.delete('fields');
  appendFileSync(requests, `${init?.method ?? 'GET'} ${decodeURIComponent(pathname).split('/events').at(-1)}?${searchParams} ${init?.body ?? ''} → ${response.status}${response.ok ? '' : ` ${await response.clone().text()}`}\n`);
  return response;
};
const inside = onlyInAgenda(noted(globalThis.fetch), id);
let interrupted: { lost: boolean; times: number } | undefined;
globalThis.fetch = async (input, init) => {
  // Only what changes something has an answer worth losing.
  const cut = interrupted?.times && (!interrupted.lost || (init?.method ?? 'GET') !== 'GET') ? interrupted : undefined;
  if (cut) cut.times--;
  const answer = cut && !cut.lost ? undefined : await inside(input, init);
  if (cut || !answer) throw new TypeError('Network request failed');
  return answer;
};
const cut: Cut = (how, times = Infinity) => {
  interrupted = { lost: how === 'lost', times };
  return () => { interrupted = undefined; };
};

const life = await openTestLife(credential.email);
const trial = { life, google: testAgenda(credential.accessToken, inside), agenda: id, cut, pause: wait };
const cases: TestResult['cases'] = [];
for (const { name, run } of testCases) {
  const problem = await run({ ...trial, told: await life.problem() }).then(() => undefined, (error: unknown) => error instanceof Error ? error.message : String(error));
  interrupted = undefined;
  cases.push({ name, ...(problem ? { problem } : {}) });
  console.log(`${cases.length} de ${testCases.length}`);
}
const path = join(folder, resultFile);
writeFileSync(`${path}.novo`, JSON.stringify({ at: Date.now(), cases } satisfies TestResult, null, 1), { mode: 0o600 });
renameSync(`${path}.novo`, path);
// Something for him to see today, written by the server.
const right = cases.filter(item => !item.problem).length;
await life.publish(life.draft({ title: `Teste do servidor: ${right} de ${cases.length} certos`, startDay: DateTime.now().setZone(zone).toISODate()!, allDay: true }));
await life.sync();
process.exit();
