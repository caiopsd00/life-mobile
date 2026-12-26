import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLifeServer } from './app.ts';
import { dataFolder, readConfig, releasePath } from './config.ts';
import { copiesStore } from './copies.ts';
import { googleAccess } from './google.ts';
import { macCopies } from './mac.ts';
import { phoneMirror } from './mirror.ts';
import { releaseStore } from './phases.ts';
import { googleReading } from './reading.ts';
import { lifeView } from './viewing.ts';
import { webPage } from './webPage.ts';
import { testAgendas, writingTest } from './writingTest.ts';

const { port, hosts, devices, mac } = readConfig();
const copies = copiesStore(join(dataFolder, 'copias'), macCopies(mac));
const released = releaseStore(releasePath).read;
const google = googleAccess(join(dataFolder, 'google.json'), `https://${hosts[0]}/google/retorno`);
const testFolder = join(dataFolder, 'teste');
const mirror = phoneMirror(join(dataFolder, 'espelho'));
const reading = googleReading(join(dataFolder, 'leitura'), copies, google, mirror, testAgendas(testFolder).all);
const writing = writingTest(testFolder, copies, google);
const view = lifeView(reading.shown);
const web = webPage(fileURLToPath(new URL('../web/dist', import.meta.url)), hosts[0]);
createLifeServer({ copies, released, hosts, devices, google, reading, writing, mirror, view, web }).listen(port, '127.0.0.1', () => console.log(`Servidor do Life na porta ${port}.`));
// Opening the database takes a few seconds: done now, the page on the computer does not wait for it.
view.state().catch(console.error);
void copies.deliverPending();
setInterval(() => void copies.deliverPending(), 15 * 60_000);
// Only once the step is released, and only reading: it follows Google as it changes, as the server will have to do later.
setInterval(() => { if (released() >= 2) void reading.run(); }, 10 * 60_000);
