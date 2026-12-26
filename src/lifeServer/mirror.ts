import { DateTime } from 'luxon';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { AppState } from 'react-native';
import { readAccount } from '../account/auth';
import { readPanelAddress } from '../airDomo/addressStore';
import { alarms } from '../../core/alarms/alarms';
import { onWritten, readMirrorBatch, readMirrorRows } from '../../core/storage';
import { hashOf, readChoices, restorableChoices } from './backup';
import { type MirrorKey, type MirrorPhone, mirrored, mirrorTables, rowsText } from '../../core/protocol/mirrorFormat';
import { compareRows, finishComparing, sendChanges, serverAddress } from './serverApi';

/** Changes made together, such as the ones of a sync, go together. */
const afterWrite = 1000;
const everyMinute = 60_000;
/** Rows in each request: an item has some 3 KB, and the server takes up to 4 MB. */
const rowsAtOnce = 400;
const largest = 3_000_000;

/** What the server has of this database, as it last said: the first request of each opening of the app only asks. */
let known: { line: string; cursor: number } | undefined;
let toldPhone = '';

/** An Android that does not answer keeps nothing else from going. */
function held<Name extends keyof MirrorPhone['alarms']>(name: Name): MirrorPhone['alarms'][Name] {
  try { return (alarms?.[name]() ?? []) as MirrorPhone['alarms'][Name]; } catch { return [] as MirrorPhone['alarms'][Name]; }
}
async function phoneNow(): Promise<MirrorPhone> {
  const account = await readAccount();
  return {
    zone: DateTime.local().zoneName!, preferences: account ? await readChoices(account.id, restorableChoices(account.id)) : {},
    alarms: { snoozes: held('snoozes'), heldRings: held('heldRings'), dispensed: held('dispensed'), dismissals: held('dismissals'), reactivated: held('reactivated') },
  };
}

/** Takes the server up to what the database has now. `greet`: says that the phone is here even with nothing new. Gives whether the server wants the two compared. */
async function send(address: string, greet = false) {
  let limit = rowsAtOnce;
  let refused = 0;
  for (;;) {
    const batch = await readMirrorBatch(known?.cursor ?? -1, limit);
    if (known?.line !== batch.line && batch.from >= 0) { known = undefined; continue; }
    if (batch.from < 0) known = undefined;
    const phone = batch.last ? await phoneNow() : undefined;
    const now = JSON.stringify(phone);
    if (phone && now !== toldPhone) batch.phone = phone;
    if (batch.last && !batch.changes.length && !batch.phone && !greet) return false;
    if (limit > 1 && JSON.stringify(batch).length > largest) { limit = Math.ceil(limit / 4); continue; }
    const { cursor, check } = await sendChanges(address, batch);
    // An answer that got lost, or a server that started over: it says from where to go on.
    if (cursor !== batch.to && ++refused > 3) throw new Error('O servidor não acompanhou o celular.');
    known = { line: batch.line, cursor };
    if (cursor !== batch.to || !batch.last) continue;
    if (phone) toldPhone = now;
    return !!check;
  }
}

const compared = 200;
/** Goes through the whole database with the server, a few rows at a time between the other things; what differs goes again. */
async function compare(address: string) {
  let rows = 0;
  for (const table of mirrorTables) {
    let after: MirrorKey | undefined;
    for (let tries = 0, more = true; more;) {
      if (AppState.currentState !== 'active') return;
      await send(address);
      const { line, cursor } = known!;
      const found = await readMirrorRows(table, after, compared, cursor);
      const upto = found?.length === compared ? mirrored[table].map(column => (found.at(-1) as Record<string, string | number>)[column]) : undefined;
      const columns = found?.length ? Object.keys(found[0]) : [...mirrored[table]];
      const range = found && { line, cursor, table, after, upto, columns, hash: await hashOf(utf8ToBytes(rowsText(columns, found)) as Uint8Array<ArrayBuffer>) };
      let answer = range && await compareRows(address, range);
      if (range && answer && !answer.same && !answer.stale) answer = await compareRows(address, { ...range, rows: found });
      // The Life was being written to: the same rows again, a few times.
      if (!found || !answer || answer.stale) { if (++tries > 20) return; continue; }
      tries = 0;
      rows += found.length;
      after = upto;
      more = !!upto;
    }
  }
  await finishComparing(address, known!.line, rows);
}

let running: Promise<void> | undefined;
let again: { greet: boolean } | undefined;
/** Sends what is waiting, one time after the other. A failure stays quiet: nothing of the phone depends on it, and the next minute tries again. */
export function sendToServer(greet = false): Promise<void> {
  if (running) { again = { greet: greet || !!again?.greet }; return running; }
  const job = async () => {
    const address = serverAddress(await readPanelAddress());
    if (!address) return;
    if (await send(address, greet)) await compare(address);
  };
  return running = job().catch(() => undefined).then(() => {
    running = undefined;
    const next = again;
    again = undefined;
    if (next) return sendToServer(next.greet);
  });
}

/** Keeps the server with what this phone has while the app is open: right after each change, when it opens or comes back, and at each minute. Returns how to stop. */
export function followWithServer() {
  let soon: ReturnType<typeof setTimeout> | undefined;
  const sendNow = () => { clearTimeout(soon); soon = undefined; void sendToServer(); };
  // Android stops the timers of an app that left the screen: what was changed just before leaving goes right away.
  const changed = () => { if (AppState.currentState === 'background') sendNow(); else soon ??= setTimeout(sendNow, afterWrite); };
  const forget = onWritten(changed);
  const listener = AppState.addEventListener('change', state => { if (state === 'active') void sendToServer(true); else if (soon) sendNow(); });
  const timer = setInterval(() => { if (AppState.currentState === 'active') changed(); }, everyMinute);
  // The opening screen reads the phone's own data first.
  const first = setTimeout(() => void sendToServer(true), 5000);
  return () => { forget(); listener.remove(); clearInterval(timer); clearTimeout(first); clearTimeout(soon); };
}
