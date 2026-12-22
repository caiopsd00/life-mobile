import { join } from 'node:path';
import { createLifeServer } from './app.ts';
import { dataFolder, readConfig, releasePath } from './config.ts';
import { copiesStore } from './copies.ts';
import { macCopies } from './mac.ts';
import { releaseStore } from './phases.ts';

const { port, hosts, devices, mac } = readConfig();
const copies = copiesStore(join(dataFolder, 'copias'), macCopies(mac));
createLifeServer({ copies, released: releaseStore(releasePath).read, hosts, devices }).listen(port, '127.0.0.1', () => console.log(`Servidor do Life na porta ${port}.`));
const deliver = () => void copies.deliverPending().catch(error => console.error(error));
deliver();
setInterval(deliver, 15 * 60_000);
