import '../loader.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Credential } from '../../core/googleCalendar/access.ts';
import { runHere } from '../device.ts';
import { talkWith } from '../worker.ts';
import { brakedNetwork } from './brake.ts';

/** The process of the Life the server keeps, in the folder it is given. `keptLife.ts` starts it and gives it the accesses to Google. */
const [folder] = process.argv.slice(2);
// Which process it is, for who looks after the server.
writeFileSync(join(folder, 'processo'), String(process.pid));
const network = brakedNetwork(folder, globalThis.fetch);
globalThis.fetch = network.fetch;
const life = import('./life.ts');
const opened = Promise.withResolvers<Awaited<ReturnType<Awaited<typeof life>['serverLife']>>>();
const parent = talkWith(process, async (question: never) => (await opened.promise).answer(question));
const authorize = (email: string) => parent.ask<Credential>({ credential: email });
runHere(folder, { read: authorize, write: authorize, forget: async token => { await parent.ask({ forget: token }); } });
opened.resolve((await life).serverLife(folder, network));
process.on('disconnect', () => process.exit());
