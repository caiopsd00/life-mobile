import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLifeServer } from './app.ts';
import { attachmentStore } from './attachments.ts';
import { dataFolder, readConfig, releasePath } from './config.ts';
import { copiesStore } from './copies.ts';
import { googleAccess } from './google.ts';
import { keptLife } from './keptLife.ts';
import { macCopies } from './mac.ts';
import { phoneMirror } from './mirror.ts';
import { openRouterPassage } from './openRouter.ts';
import { billsCall, followArrival, followBookings, panelPassage } from './panel.ts';
import { releaseStore } from './phases.ts';
import { googleReading } from './reading.ts';
import { lifeView } from './viewing.ts';
import { webPage } from './webPage.ts';
import { testAgendas, writingTest } from './writingTest.ts';

const { port, hosts, devices, mac, panel = 'http://127.0.0.1:4310' } = readConfig();
const copies = copiesStore(join(dataFolder, 'copias'), macCopies(mac));
const released = releaseStore(releasePath).read;
const google = googleAccess(join(dataFolder, 'google.json'), `https://${hosts[0]}/google/retorno`);
const testFolder = join(dataFolder, 'teste');
const mirror = phoneMirror(join(dataFolder, 'espelho'));
const reading = googleReading(join(dataFolder, 'leitura'), copies, google, mirror, testAgendas(testFolder).all);
const writing = writingTest(testFolder, copies, google);
const view = lifeView(reading.shown);
const life = keptLife(join(dataFolder, 'central'), google);
const openRouter = openRouterPassage(join(dataFolder, 'openrouter.json'));
const attachments = attachmentStore(join(dataFolder, 'central', 'anexos'));
const web = webPage(fileURLToPath(new URL('../web/dist', import.meta.url)), hosts[0]);
createLifeServer({ copies, released, hosts, devices, google, reading, writing, mirror, view, life, openRouter, attachments, panel: panelPassage(panel), web }).listen(port, '127.0.0.1', () => console.log(`Servidor do Life na porta ${port}.`));
/** From the last step on, the server keeps a Life of its own, which follows Google by itself. */
const keeps = async () => released() >= 5 && await life.whole();
// Opening the database takes a few seconds: done now, the page on the computer does not wait for it.
keeps().then(async kept => { if (!kept) await view.state(); }).catch(console.error);
void copies.deliverPending();
setInterval(() => void copies.deliverPending(), 15 * 60_000);
// Only once the step is released, and only reading: it follows Google as it changes, as the server will have to do later.
setInterval(() => { if (released() < 5) life.rest(); }, 60_000);
setInterval(() => void keeps().then(kept => { if (released() >= 2 && !kept) void reading.run(); }, console.error), 10 * 60_000);
// The panel says when to call him to pay, and the Life rings as with any alarm of his.
setInterval(() => void keeps().then(async kept => { const call = kept ? await billsCall(panel) : undefined; if (call !== undefined) await life.bills(call); }).catch(console.error), 60_000);
// He touched the button on the panel and waits to see it done: asked often, one at a time.
let following = false;
setInterval(() => {
  if (following) return;
  following = true;
  void keeps().then(async kept => { if (kept) { await followArrival(panel, life.moveAlarm); await followBookings(panel, life.fillAgenda); } }).catch(console.error).finally(() => { following = false; });
}, 3000);
// What a conversation deleted on the phone had leaves the server too.
setInterval(() => void keeps().then(async kept => { if (kept) attachments.tidy(new Set(await life.attachments())); }).catch(console.error), 10 * 60_000);
