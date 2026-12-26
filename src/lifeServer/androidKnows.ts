import { alarms } from '../phone/alarms';

/**
 * Up to where Android goes with the server. With the Life closed it asks the server by itself if there is more, and wakes the Life
 * then: so it only hears of what its plan of alerts was already made with.
 */
type Known = { address: string; line: string; cursor: number; held: string };
const nothing: Known = { address: '', line: '', cursor: 0, held: '' };

/** How many times something came. The Life just opened does not know what the plan Android has was made with. */
let came = 1;
let planned = 0;
let last: Known | undefined;
let told = '';

export const cameIn = () => { came++; };
/** Whether something came after the last plan. */
export const unplanned = () => planned !== came;
export function planning() {
  const from = came;
  return () => { planned = from; tell(); };
}

/** What Android holds apart from the plan, before it is told to the server: what changes meanwhile is still to tell. */
export function heldMark() { try { return alarms?.heldMark() ?? ''; } catch { return ''; } }

/** All of the server up to here is in this phone, and the server knows how the alarms were. */
export function talked(known: Known) { last = known; tell(); }
/** Nothing here is of the server, or the user still has to choose between the two: there is nothing to ask. */
export function forgetServer() { last = nothing; tell(); }

function tell() {
  if (!alarms || !last || last !== nothing && unplanned()) return;
  const next = JSON.stringify(last);
  if (next === told) return;
  told = next;
  const { address, line, cursor, held } = last;
  // Not taken, it goes with the next talk.
  void Promise.resolve().then(() => alarms!.followServer(address, line, cursor, held)).catch(() => { if (told === next) told = ''; });
}
