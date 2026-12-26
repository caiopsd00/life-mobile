import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runOn } from '../core/device.ts';
import type { Credential } from '../core/googleCalendar/access.ts';
import { copyDatabase } from '../core/protocol/copyFormat.ts';
import { overDatabase } from './database.ts';

type Authorize = (email: string) => Promise<Credential>;
const refuse = async () => { throw new Error('Aqui o servidor só lê o Google Agenda.'); };

/**
 * What this computer gives the Life's rules, over the database in `folder`: never the folder of a safety copy, as opening a
 * database brings it to this version. Without `accounts` they do not reach Google; without `write` they only read it.
 */
export const runHere = (folder: string, accounts?: { read: Authorize; write?: Authorize; forget?: (token: string) => Promise<void> }) => runOn({
  place: 'computer',
  newId: randomUUID,
  fetch,
  // The phone keeps its choices to itself, such as the panel's address: the server has none of them.
  choices: { read: async () => null, save: async () => undefined, forget: async () => undefined },
  openDatabase: async () => overDatabase(new DatabaseSync(join(folder, copyDatabase), { enableForeignKeyConstraints: false })),
  google: accounts ? { connect: refuse, authorize: accounts.read, authorizeCreate: accounts.write ?? refuse, authorizeProfile: refuse, authorizePeople: refuse, forgetToken: accounts.forget ?? (async () => undefined) } : null,
  alarms: null,
  readAttachment: async () => { throw new Error('Os anexos ficam no celular.'); },
});
