import { device } from '../../core/device';
import { queue } from '../../core/googleCalendar/access';
import { keepsBack, releaseSending } from '../../core/googleCalendar/sync';
import { readPanelAddress } from '../../core/airDomo/address';
import type { MirrorTable } from '../../core/protocol/mirrorFormat';
import { mirrorTables } from '../../core/protocol/mirrorFormat';
import { askAgainFor } from '../../core/protocol/pageActions';
import type { LifeServer } from '../../core/protocol/serverActions';
import { fromWire, toWire } from '../../core/protocol/wire';
import { serialQueue } from '../../core/shared/serialQueue';
import { errorMessage } from '../../core/shared/text';
import { lifePart, type PartSide } from '../../core/protocol/exchangeFormat';
import { passToServer, readExchange, readSeen, takeAnswer, takeBack } from '../../core/storage/exchangePhone';
import { agendasKeptHere } from '../../core/storage';
import { compareAll } from './compare';
import { cameIn, forgetServer, heldMark, planning, talked, unplanned } from './androidKnows';
import { largest, rowsAtOnce } from './mirror';
import { phoneNow } from './phoneNow';
import { compareParts, finishComparingParts, giveBack, runAction, sendExchange, serverAddress, Unreachable } from './serverApi';

/** The phone and the server going on with one Life: what changed here goes, and what changed there comes. */

/** Up to which change of this phone the server has, as it last said: the first request of each opening of the app only asks. */
let cursor = -1;
let toldPhone = '';
const inTurn = serialQueue();
/** The request that waits for the server to have something to tell: any other one takes its place. */
let waiting: AbortController | undefined;
/** How many wait for their turn: one of them would only go after the long wait of the one before. */
let queued = 0;

const listeners = new Set<() => void>();
/** Calls back each time something of the server came in; returns how to stop. */
export function onServerNews(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Something else of the server came in, which the screens show too. */
export const tellNews = () => { for (const listener of listeners) listener(); };

type Talked = {
  /** The server wants the two compared. */
  check?: boolean;
  /** A change here can still be undone, and with it on hold what the server has waits too. */
  holding?: boolean;
};
type State = {
  apart?: PartSide[];
  /** Why the last talk did not go through; `refused`: the last time the server answered and did not take it, and how many in a row. */
  problem?: string; refused?: { text: string; times: number };
};
let state: State = {};
const watchers = new Set<() => void>();
function setState(next: State) {
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  for (const watcher of watchers) watcher();
}
/** Calls back each time how the two are with each other changes; returns how to stop. */
export function watchTalks(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
/** Who keeps each part, for the server, when this phone does not have what it keeps: until the user chooses which of the two goes on, nothing goes or comes. */
export const lifeApart = () => state.apart;
/** Why what changes here does not reach the server, until a talk goes through. */
export const talkProblem = () => state.problem;
/** What does not pass by itself, and only the user can solve; one refusal alone can be of a server that is just starting. */
export const standstill = () => state.apart ? apartError : (state.refused?.times ?? 0) >= 3 ? state.refused!.text : undefined;
/** The one that goes on is this phone, also without the server: gives how many changes of the server may not have reached Google. */
export function stayWithPhone() {
  waiting?.abort();
  return queue(() => inTurn(async () => { const lost = await takeBack(state.apart); setState({}); forgetServer(); return lost; }));
}

const apartError = 'Este celular e o servidor têm versões diferentes do Life. Em Configurações, “Life no servidor”, escolha com qual continuar.';

async function goThrough(address: string, wait: number | undefined, signal: AbortSignal): Promise<Talked> {
  let limit = rowsAtOnce;
  let news = false;
  try {
    for (let refused = 0; ;) {
      // Taking back a change of a series has to find it still here.
      const back = keepsBack();
      const request = await readExchange(cursor, limit, back);
      const held = heldMark();
      const phone = request.last ? await phoneNow() : undefined;
      const now = JSON.stringify(phone);
      if (phone && now !== toldPhone) request.phone = phone;
      if (limit > 1 && JSON.stringify(request.changes).length > largest) { limit = Math.ceil(limit / 4); continue; }
      // With a part of the server's news here, the rest is not something to wait for.
      const quiet = request.last && !request.seen?.got && !request.changes.length && !request.asked.length && !request.phone;
      const answer = await sendExchange(address, { ...request, ...(quiet && wait ? { wait } : {}) }, signal);
      setState({ ...state, apart: answer.apart ? answer.sides : undefined });
      if (answer.apart) { forgetServer(); throw new Error(apartError); }
      const { left, changed } = await takeAnswer(answer);
      if (changed) { news = true; cameIn(); }
      if (answer.cursor !== request.to && ++refused > 3) throw new Error('O servidor não acompanhou o celular.');
      cursor = answer.cursor;
      if (answer.cursor !== request.to || !request.last) continue;
      if (phone) toldPhone = now;
      if (!left && !answer.more) {
        if ((await agendasKeptHere())(lifePart)) forgetServer(); else talked({ address, line: answer.line, cursor: answer.upto, held });
      }
      if (back && left) return { holding: true };
      if (!left && !answer.more) return { check: answer.check };
    }
  // Only once, and with all that came: the screens and the alarms read everything again.
  } finally { if (news) tellNews(); }
}

/** Takes each side up to what the other has. `wait`: with nothing to tell, stays until the server has something, for up to this long. `limit`: gives up after it. */
export function talk(address: string, wait?: number, limit?: number): Promise<Talked> {
  waiting?.abort();
  const stop = new AbortController();
  const late = limit === undefined ? undefined : setTimeout(() => stop.abort(), limit);
  queued++;
  return inTurn(async () => {
    queued--;
    if (stop.signal.aborted) return {};
    if (wait) waiting = stop;
    try {
      const talked = await goThrough(address, queued ? undefined : wait, stop.signal);
      setState({});
      return talked;
    } catch (error) {
      // Another one took its place, and says the same.
      if (stop.signal.aborted) return {};
      const text = errorMessage(error, 'O celular não conseguiu falar com o servidor.');
      setState({ ...state, problem: text, ...(error instanceof Unreachable ? {} : { refused: { text, times: (state.refused?.times ?? 0) + 1 } }) });
      throw error;
    }
    finally { clearTimeout(late); if (waiting === stop) waiting = undefined; }
  });
}

export async function compareWithServer(address: string) {
  let line = '';
  const rows = await compareAll(mirrorTables.filter((table): table is Exclude<MirrorTable, 'google_accounts'> => table !== 'google_accounts'), async () => {
    await talk(address);
    const { line: own, seen } = await readSeen();
    line = own;
    return { line, cursor, seen };
  }, range => compareParts(address, range));
  if (rows !== undefined) await finishComparingParts(address, line, rows);
}

const addressNow = async () => {
  const address = serverAddress(await readPanelAddress());
  if (!address) throw new Error('Abra primeiro o painel do Air Domo neste celular e salve o endereço. O Life usa o mesmo servidor.');
  return address;
};

/** What the Life's rules ask of the server at once. */
export const lifeServer: LifeServer = {
  async run<T>(action: Parameters<LifeServer['run']>[0], ...args: unknown[]) {
    const address = await addressNow();
    // What is about to be done there counts on everything that was done here. A sync only goes by, and what can still be undone waits.
    if (action !== 'sendQueuedGoogleCreation') releaseSending();
    await talk(address);
    const request = { id: device.newId(), args: toWire(args) };
    const began = Date.now();
    const ask = async () => fromWire(await runAction(address, action, request)) as T;
    // The answer can get lost with the thing already done: asked again by the same id, it is only told what came of it.
    try { return await ask().catch(error => { if (error instanceof Unreachable && Date.now() - began < askAgainFor) return ask(); throw error; }); }
    finally { await talk(address); }
  },
  async catchUp(limit) {
    let late: ReturnType<typeof setTimeout> | undefined;
    try {
      if ((await agendasKeptHere())(lifePart)) { forgetServer(); return false; }
      const address = await addressNow();
      // The one before it may still wait for its own answer.
      await Promise.race([talk(address, undefined, limit), new Promise(resolve => { late = setTimeout(resolve, limit); })]);
    } catch { /* The plan goes with what is here. */ } finally { clearTimeout(late); }
    return unplanned();
  },
  planning,
};

/** Leaves these parts with the server, once everything is there and nothing talks to Google. */
export const passParts = (parts: string[]) => queue(async () => {
  const address = await addressNow();
  for (let tries = 0; tries < 5; tries++) {
    await talk(address);
    if (!await passToServer(parts, cursor)) continue;
    await talk(address);
    return;
  }
  throw new Error('O Life estava mudando enquanto eu passava. Nada mudou de lugar. Tente de novo.');
});
/** Takes these parts back: the server lets go of them, and what it had comes along. */
export async function takePartsBack(parts: string[]) {
  const address = await addressNow();
  await talk(address);
  await giveBack(address, parts);
  await talk(address);
}
/** Tells the server to let go of everything, when it does not take what this phone says: until it does, it would go on as if it kept it. */
export const freeServer = async () => giveBack(await addressNow(), [lifePart]);
