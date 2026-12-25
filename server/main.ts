import { join } from 'node:path';
import { createLifeServer } from './app.ts';
import { dataFolder, readConfig, releasePath } from './config.ts';
import { copiesStore } from './copies.ts';
import { googleAccess } from './google.ts';
import { macCopies } from './mac.ts';
import { releaseStore } from './phases.ts';
import { googleReading } from './reading.ts';
import { testAgendas, writingTest } from './writingTest.ts';

const { port, hosts, devices, mac } = readConfig();
const copies = copiesStore(join(dataFolder, 'copias'), macCopies(mac));
const released = releaseStore(releasePath).read;
const google = googleAccess(join(dataFolder, 'google.json'), `https://${hosts[0]}/google/retorno`);
const testFolder = join(dataFolder, 'teste');
const reading = googleReading(join(dataFolder, 'leitura'), copies, google, testAgendas(testFolder).all);
const writing = writingTest(testFolder, copies, google);
createLifeServer({ copies, released, hosts, devices, google, reading, writing }).listen(port, '127.0.0.1', () => console.log(`Servidor do Life na porta ${port}.`));
void copies.deliverPending();
setInterval(() => void copies.deliverPending(), 15 * 60_000);
// Only once the step is released, and only reading: it follows Google as it changes, as the server will have to do later.
setInterval(() => { if (released() >= 2) void reading.run(); }, 10 * 60_000);
