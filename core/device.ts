import type { PhoneAlarms } from './alarms/phoneAlarms';
import type { AttachmentPart } from './assistant/chat';
import type { Attachment } from './assistant/history';
import type { GoogleAccounts } from './googleCalendar/access';
import type { LifeServer } from './protocol/serverActions';
import type { Database } from './storage/database';

/** What the Life's rules need from where they run. The app, the server and the page on the computer each give their own. */
export type Device = {
  /** Where the user is when something of the Life runs here: what is done for the page on the computer is of the computer. */
  place: 'phone' | 'computer';
  /** On the computer, which of the pages open this one is; the phone has only one Life open. */
  tab?: string;
  newId: () => string;
  /** For answers that come in parts, as the Assistant's. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Keys and choices, kept apart from the database. */
  choices: { read: (key: string) => Promise<string | null>; save: (key: string, value: string) => Promise<void>; forget: (key: string) => Promise<void> };
  /** Opens one more connection to the Life's database. */
  openDatabase: () => Promise<Database>;
  /** The Google accounts connected here; null where the Life does not talk to Google. */
  google: GoogleAccounts | null;
  /** What rings; null anywhere but on Android. */
  alarms: PhoneAlarms | null;
  /** Only on the phone, once the server is what keeps some part of the Life. */
  server?: LifeServer;
  readAttachment: (attachment: Attachment) => Promise<AttachmentPart>;
  /** The company whose account points to the work agenda by itself, chosen in the build. */
  workspace?: { domain?: string; label?: string };
};

export const device = {} as Device;
/** Comes before anything else of the Life runs. */
export const runOn = (given: Device) => { Object.assign(device, given); };
