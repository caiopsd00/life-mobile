import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime, Settings } from 'luxon';
import { domoKey } from '../../core/airDomo/reservations.ts';
import { device } from '../../core/device.ts';
import { queue } from '../../core/googleCalendar/access.ts';
import { sendQueuedGoogleCreation, syncGoogleCalendars } from '../../core/googleCalendar/sync.ts';
import { copyDatabase } from '../../core/protocol/copyFormat.ts';
import { type ExchangeAnswer, type ExchangeRange, type ExchangeRequest, type Handed, lifePart } from '../../core/protocol/exchangeFormat.ts';
import type { MirrorPhone } from '../../core/protocol/mirrorFormat.ts';
import { type ActionAnswer, type ActionRequest, askAgainFor } from '../../core/protocol/pageActions.ts';
import type { ViewQuestion, ViewState } from '../../core/protocol/viewFormat.ts';
import { fromWire, toWire } from '../../core/protocol/wire.ts';
import { answerExchange, beServer, compareWithPhone, returnToPhone } from '../../core/storage/exchangeServer.ts';
import * as db from '../../core/storage/index.ts';
import { lastChangeIn, readAlarmsMark } from '../../core/storage/mirrorChanges.ts';
import { onHanded, Refused } from '../../core/storage/sides.ts';
import { checksLog } from '../checks.ts';
import { replaceFile } from '../files.ts';
import type { MirrorCheck } from '../mirror.ts';
import { answerRead } from '../reads.ts';
import { actionNamed } from './actions.ts';
import { type BillsCall, type BillsMade, followBills } from './billsAlarm.ts';
import type { brakedNetwork } from './brake.ts';
import { copyDatabaseTo, databaseCopies } from './dailyCopy.ts';
import { type FillCall, fillAgenda } from './fillAgenda.ts';
import { type MoveCall, moveAlarm } from './moveAlarm.ts';

/**
 * `line`: the phone's database, once all of it is here; `at`: when it last spoke; `told`: up to which change of this database it has;
 * `carried`: the orders for the alarms it had been through when it told `phone`; `bills`: the calls to pay that became alarms.
 */
type Kept = { line?: string; at?: number; told?: number; phone?: MirrorPhone; carried?: number[]; check?: MirrorCheck; bills?: BillsMade };
/** What `keptLife.ts` asks of this process. */
export type LifeQuestion = { exchange: ExchangeRequest } | { compare: ExchangeRange } | { compared: { line: string; rows: number } } | { askToCompare: true } | { giveBack: string[] } | { copyFor: 'phone' }
  | { read: ViewQuestion } | { state: true } | { mark: true } | { phase: true } | { run: string } & ActionRequest | { accounts: string[] } | { release: true } | { attachments: true } | { bills: BillsCall | null } | { move: MoveCall } | { fill: FillCall };

/** A copy of the database in a file of its own, and what the phone keeps outside it. */
export type LifeCopy = { path: string; phone: MirrorPhone };
/** How it goes, for the step to say. */
export type LifePhase = Pick<Kept, 'at' | 'check'> & { /** Some part of the Life is already kept here. */ keeps: boolean; stopped: boolean; problems: string[]; /** The ones connected on the phone. */ accounts?: string[]; /** Why nothing of it can be told. */ broken?: string };

const minute = 60_000;
const CHECK_EVERY = 20 * 60 * minute;
/** The answer that waits for something to tell never takes longer than this, for the connection not to be taken for dead. */
const LONGEST_WAIT = 25_000;
/** What the page shows that is not in the agendas nor in the commitments. */
const alsoShown = ['decoration_removals', 'review_progress', 'assistant_messages', 'life_settings', 'alarm_orders'] as const;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * The Life the server keeps, in the one process that writes to its database: it goes on with the phone, does what the page asks and
 * follows Google with what is kept here.
 */
export async function serverLife(folder: string, network: ReturnType<typeof brakedNetwork>, now: () => number = Date.now) {
  const statePath = join(folder, 'estado.json');
  let kept: Kept = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) as Kept : {};
  const follow = () => { if (kept.phone) { Settings.defaultZone = kept.phone.zone; device.workspace = kept.phone.workspace; } };
  function save(next: Partial<Kept>) {
    kept = { ...kept, ...next };
    replaceFile(statePath, JSON.stringify(kept));
    follow();
  }
  follow();
  const noteCheck = checksLog(folder, () => kept.check);
  await db.prepareDatabase();
  await beServer(kept.told);
  await db.holdEarlierChanges();
  const own = join(folder, copyDatabase);
  const copies = databaseCopies(join(folder, 'copias'), own);

  let used = 0;
  let read = 0;
  let copyFailed = -Infinity;
  const failed = (error: unknown) => console.error(error);
  let soon: NodeJS.Timeout | undefined;
  /** What the phone or the page left for Google goes right after it, all of it together. */
  function sendSoon() {
    clearTimeout(soon);
    soon = setTimeout(() => void db.waitsForGoogle().then(waits => { if (waits) { read = now(); return sendQueuedGoogleCreation(); } }).catch(failed), 300);
  }
  function lookAround() {
    if (now() - read >= (now() - used < 2 * minute ? minute : 5 * minute)) { read = now(); void syncGoogleCalendars().catch(failed); }
    const today = DateTime.local().toISODate();
    if (kept.line && !copies.has(today) && now() - copyFailed > 60 * minute) void copies.save(today).catch((error: unknown) => { copyFailed = now(); failed(error); });
  }
  // At once too: the process before this one may have stopped with something on its way to Google.
  lookAround();
  const everyNow = setInterval(lookAround, 15_000);

  let turn = 0;
  let wake: (() => void) | undefined;
  db.onWritten(() => wake?.());
  const news = (request: ExchangeRequest, answer: ExchangeAnswer) => answer.rows.length > 0 || answer.handed.length > 0 || answer.answered.length > 0 || answer.more || !!answer.check
    || answer.sides.length !== request.sides.length || answer.sides.some(({ part, epoch }) => request.sides.find(known => known.part === part)?.epoch !== epoch);
  let compareNow = false;
  /** What was found in the comparison that is going on. */
  let found: { line: string; different: string[] } | undefined;

  async function exchange(request: ExchangeRequest) {
    // Only one waits: with another one here, the phone no longer listens to it.
    const mine = ++turn;
    wake?.();
    if (request.wait) used = now();
    const answer = await answerExchange(request, () => {
      save({ check: undefined });
      return copies.save(`${DateTime.local().toFormat("yyyy-MM-dd'T'HHmmss")}-antes-de-receber-tudo`);
    });
    if (answer.apart) return answer;
    // What was compared is no longer what is here: it is compared again before anything counts on it.
    if (request.line !== kept.line && kept.check) save({ check: undefined });
    const whole = request.last && answer.cursor === request.to;
    // With nothing new to say of itself, the phone is as it was: also after an order that changed nothing there.
    const carried = request.last ? { carried: (await db.loadAlarmOrders()).flatMap(({ id, done }) => done === undefined ? [] : id) } : {};
    if (request.phone || whole) save({ ...carried, ...(request.phone ? { phone: request.phone } : {}), ...(whole ? { line: request.line, at: now(), told: answer.upto } : {}) });
    if (whole && db.letEarlierChangesGo() || request.asked.length) sendSoon();
    const complete = (given: ExchangeAnswer): ExchangeAnswer => {
      const check = whole && !given.more && (compareNow || now() - (kept.check?.at ?? 0) > CHECK_EVERY);
      return { ...given, ...(network.braked() ? { stopped: true } : {}), ...(check ? { check } : {}) };
    };
    let last = complete(answer);
    if (!request.wait || !whole) return last;
    const quiet: ExchangeRequest = { ...request, from: request.to, changes: [], asked: [] };
    for (const until = now() + Math.min(request.wait, LONGEST_WAIT); mine === turn && !news(request, last) && now() < until;) {
      const called = await new Promise<boolean>(done => {
        const timer = setTimeout(() => done(false), until - now());
        wake = () => { clearTimeout(timer); done(true); };
      });
      if (!called || mine !== turn) break;
      last = complete(await answerExchange(quiet));
    }
    return last;
  }

  /** What was asked lately, by its id: the same one again is only told what came of it. */
  const asked = new Map<string, { at: number; result: Promise<ActionAnswer> }>();
  const opening = randomUUID();
  /** What each action still being done took from one record to another. What another one took meanwhile is as true. */
  const taking = new Set<Handed[]>();
  onHanded(handed => { for (const list of taking) list.push(...handed); });
  async function act(name: string, args: unknown): Promise<ActionAnswer> {
    const handed: Handed[] = [];
    taking.add(handed);
    try { return { result: toWire(await actionNamed(name)(...fromWire(args) as unknown[])), ...(handed.length ? { handed } : {}) }; } finally { taking.delete(handed); }
  }
  function run(name: string, { id, args, opening: first }: ActionRequest) {
    used = now();
    for (const [old, { at }] of asked) if (now() - at > 2 * askAgainFor) asked.delete(old);
    const before = asked.get(id);
    if (before) return before.result;
    if (first !== undefined && first !== opening) throw new Refused('O servidor reiniciou no meio desta mudança e não sabe se ela foi feita. Confira como ficou antes de tentar de novo.');
    const result = act(name, args);
    asked.set(id, { at: now(), result });
    result.then(sendSoon, () => undefined);
    return result;
  }

  const keepsLife = async () => (await db.agendasKeptHere())(lifePart);

  async function state(): Promise<ViewState | undefined> {
    used = now();
    if (!kept.line || !kept.at) return;
    const accounts = await db.listGoogleAccounts();
    // Of the agendas still on the phone, only what it had read when it last spoke is here.
    const [here, sources] = [await db.agendasKeptHere(), await db.listGoogleSources()];
    const reads = [...accounts.flatMap(({ syncedAt }) => syncedAt ?? []), ...(sources.some(({ id }) => !here(id)) ? [kept.at] : [])];
    const problem = network.braked() ? 'O servidor parou de mandar mudanças ao Google, porque eram muitas de uma vez. Confira a sua agenda e libere no celular, em “Life no servidor”.' : accounts.find(account => account.problem)?.problem
      ?? (db.holdsEarlierChanges() ? 'Há mudanças esperando o celular para ir ao Google. Abra o Life nele.' : undefined);
    const [overview, changed, editable, every] = [await answerRead({ read: 'overview' }), await lastChangeIn(alsoShown), await keepsLife(), await db.loadAlarmOrders()];
    // Read last and all at once: what the phone told and what it had carried out by then go together.
    const { at, phone, carried } = kept;
    const orders = every.filter(({ id }) => !carried?.includes(id));
    const seen = digest(JSON.stringify([overview, phone, orders, changed]));
    return { version: `servidor:${seen}`, phone: { at: at!, live: true }, device: phone, opening, ...(orders.length ? { orders } : {}), ...(accounts.length ? { google: { at: reads.length ? Math.min(...reads) : undefined, problem: problem ?? undefined } } : {}),
      editable };
  }

  return {
    async answer(question: LifeQuestion): Promise<unknown> {
      if ('exchange' in question) return exchange(question.exchange);
      if ('read' in question) { used = now(); return answerRead(question.read); }
      if ('state' in question) return state();
      // The phone asks it asleep, every few minutes: that is not someone using the Life.
      if ('mark' in question) return readAlarmsMark();
      if ('phase' in question) return { accounts: kept.phone?.accounts, at: kept.line ? kept.at : undefined, check: kept.check, keeps: await keepsLife(), stopped: network.braked(), problems: (await db.listGoogleAccounts()).flatMap(({ email, problem }) => problem ? [`${email}: ${problem}`] : []) } satisfies LifePhase;
      if ('bills' in question) {
        if (!kept.line || !await keepsLife()) return;
        const [before, bills] = [kept.bills ?? {}, await followBills(question.bills, kept.bills ?? {})];
        if (JSON.stringify(bills) !== JSON.stringify(before)) save({ bills });
        return;
      }
      if ('move' in question) return kept.line && kept.phone && await keepsLife() ? moveAlarm(question.move, kept.phone.alarms, kept.carried) : 'o servidor ainda não cuida do Life.';
      if ('fill' in question) return kept.line && kept.phone && await keepsLife() ? fillAgenda(question.fill, kept.phone.preferences[domoKey] ?? '', sendSoon) : 'o servidor ainda não cuida do Life.';
      if ('attachments' in question) return (await db.sentAttachments()).map(({ key }) => key);
      if ('run' in question) return run(question.run, question);
      if ('compare' in question) {
        const { different, ...answer } = await compareWithPhone(question.compare, digest);
        const { line } = question.compare;
        if (found?.line !== line) found = { line, different: [] };
        found.different.push(...different ?? []);
        return answer;
      }
      if ('compared' in question) {
        const { line, rows } = question.compared;
        const different = found?.line === line ? found.different : [];
        found = undefined;
        compareNow = false;
        if (different.length) console.error(`Conferência com o celular: ${different.length} diferenças.`, different.slice(0, 50));
        const check = { at: now(), rows, different: different.length, samples: different.slice(0, 50) };
        noteCheck(check);
        save({ check });
        return;
      }
      // Not while something of it is halfway between here and Google.
      if ('giveBack' in question) return queue(() => returnToPhone(question.giveBack));
      if ('copyFor' in question) {
        // Keeping nothing, as after losing its database, it has no more than the phone that asks.
        if (!kept.line || !kept.phone || !await keepsLife()) throw new Refused('O servidor ainda não tem o Life inteiro. Continue com o que está neste celular.');
        const path = join(folder, 'para-o-celular.db');
        await copyDatabaseTo(own, path);
        return { path, phone: kept.phone } satisfies LifeCopy;
      }
      if ('askToCompare' in question) { compareNow = true; wake?.(); return; }
      if ('accounts' in question) {
        const known = new Set((await db.listGoogleAccounts()).map(({ email }) => email));
        for (const email of question.accounts) if (!known.has(email)) { await db.connectGoogleAccount(email); await db.setGoogleWritePermission(email, true); }
        read = 0;
        lookAround();
        return;
      }
      network.release();
      read = 0;
      lookAround();
    },
    close() { clearInterval(everyNow); clearTimeout(soon); wake?.(); },
  };
}
