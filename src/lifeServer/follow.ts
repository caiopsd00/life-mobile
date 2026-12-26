import { AppState } from 'react-native';
import { readPanelAddress } from '../../core/airDomo/address';
import { onLetGo } from '../../core/googleCalendar/sync';
import { notReleased } from '../../core/protocol/phaseFormat';
import { agendasKeptHere, onWritten } from '../../core/storage';
import { lifePart } from '../../core/protocol/exchangeFormat';
import { exchangeAttachments } from './attachmentExchange';
import { compareWithServer, talk } from './exchange';
import { compareMirror, sendMirror } from './mirror';
import { serverAddress } from './serverApi';

/** Changes made together, such as the ones of a sync, go together. */
const afterWrite = 1000;
const everyMinute = 60_000;
/** How long the server may take to answer when it has nothing to tell. */
const longestWait = 25_000;
/** How long the photos of a message just sent hold what changed. */
const photosFirst = 10_000;
/** Between the tries of a phone that cannot reach the server, longer and longer. */
const pauses = [5000, 15_000, 60_000];

const addressNow = async () => serverAddress(await readPanelAddress());
/** The two go on with one Life: the server says when, and with something of it kept there is no other way. */
let together = false;

async function once(greet: boolean) {
  const address = await addressNow();
  if (!address) return;
  const passed = !(await agendasKeptHere())(lifePart);
  if (!together && !passed) {
    const { check, exchange } = await sendMirror(address, greet);
    if (!exchange) { if (check) await compareMirror(address); return; }
  }
  together = true;
  try {
    // A photo goes before the message it is in, for the computer to find it, but the rest does not wait long for it.
    if (passed) await Promise.race([exchangeAttachments(address), new Promise(resolve => { setTimeout(resolve, photosFirst); })]);
    const { check } = await talk(address);
    if (passed) void exchangeAttachments(address);
    if (check) await compareWithServer(address);
  } catch (error) {
    // The server went back to the step before, where the phone keeps everything.
    if (!passed && error instanceof Error && error.message === notReleased) together = false;
    throw error;
  }
}

let running: Promise<void> | undefined;
let again: { greet: boolean } | undefined;
let stay: (() => void) | undefined;
/** Goes through what is waiting, one time after the other. A failure stays quiet: nothing of the phone depends on it, and the next minute tries again. */
export function sendToServer(greet = false): Promise<void> {
  if (running) { again = { greet: greet || !!again?.greet }; return running; }
  return running = once(greet).catch(() => undefined).then(() => {
    running = undefined;
    const next = again;
    again = undefined;
    if (next) return sendToServer(next.greet);
    stay?.();
  });
}

/**
 * Keeps the server with what this phone has while the app is open: right after each change, when it opens or comes back, and at
 * each minute. Once the two go on together, what changes there comes as it changes. Returns how to stop.
 */
export function followWithServer() {
  let soon: ReturnType<typeof setTimeout> | undefined;
  const sendNow = () => { clearTimeout(soon); soon = undefined; void sendToServer(); };
  // Android stops the timers of an app that left the screen: what was changed just before leaving goes right away.
  const changed = () => { if (AppState.currentState === 'background') sendNow(); else soon ??= setTimeout(sendNow, afterWrite); };

  let over = false;
  let staying = false;
  let failures = 0;
  let pause: ReturnType<typeof setTimeout> | undefined;
  /** Leaves a question with the server for as long as the app is on the screen; its answer is what changed there. */
  async function wait() {
    if (over || staying || pause || !together || AppState.currentState !== 'active') return;
    staying = true;
    let holding: boolean | undefined;
    try {
      const address = await addressNow();
      const { check, holding: held } = await talk(address, longestWait);
      holding = held;
      failures = 0;
      if (!(await agendasKeptHere())(lifePart)) void exchangeAttachments(address);
      if (check) void sendToServer(true);
    } catch {
      if (!over) pause = setTimeout(() => { pause = undefined; void wait(); }, pauses[Math.min(failures++, pauses.length - 1)]);
    } finally { staying = false; }
    // Asked again now, it would only say the same: once let go, what waits is sent, and this goes on after it.
    if (!running && !holding) void wait();
  }
  stay = () => void wait();
  const back = () => { clearTimeout(pause); pause = undefined; failures = 0; void sendToServer(true); };

  const forget = [onWritten(changed), onLetGo(changed)];
  const listener = AppState.addEventListener('change', state => { if (state === 'active') back(); else if (soon) sendNow(); });
  const timer = setInterval(() => { if (AppState.currentState === 'active') changed(); }, everyMinute);
  // The opening screen reads the phone's own data first.
  const first = setTimeout(() => void sendToServer(true), 5000);
  return () => { over = true; stay = undefined; for (const stop of forget) stop(); listener.remove(); clearInterval(timer); clearTimeout(first); clearTimeout(soon); clearTimeout(pause); };
}
