import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { device } from '../device';

/**
 * The id of a commitment made from an item of the panel: its beginning tells which item it is, so that the agenda does not take
 * the same one twice from two devices at once. The end is another one each time, as Google never takes the id of a deleted event again.
 */
export const newBookingId = (calendarId: string, key: string) =>
  `domo-${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([calendarId, key])))).slice(0, 32)}-${device.newId()}`;
/** What every commitment of the same item begins with; nothing for any other commitment. */
export const bookingMark = (id: string) => /^domo-[0-9a-f]{32}-/.exec(id)?.[0];
