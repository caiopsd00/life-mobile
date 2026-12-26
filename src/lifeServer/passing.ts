import { syncGoogleCalendars } from '../../core/googleCalendar/sync';
import { lifePart } from '../../core/protocol/exchangeFormat';
import { listGoogleAccounts, loadOverview } from '../../core/storage';
import { readWaiting } from '../../core/storage/exchangePhone';
import { readPanelAddress } from '../../core/airDomo/address';
import { exchangeAttachments } from './attachmentExchange';
import { sendBackup } from './backup';
import { freeServer, lifeApart, passParts, stayWithPhone, takePartsBack, talkProblem } from './exchange';
import { sendToServer } from './follow';
import { describeParts, type LifeParts } from './parts';
import { checkLife, readPhases, serverAddress } from './serverApi';
import { percent } from './texts';

/** What the screen “Life no servidor” does with the agendas, each thing one action of `runPhaseAction`. */

export async function readParts(): Promise<LifeParts> {
  const { calendars } = await loadOverview();
  const connected = (await listGoogleAccounts()).map(({ email }) => email);
  const { accounts: servers, ...waiting } = await readWaiting();
  return { calendars, connected, servers, ...waiting, apart: lifeApart(), problem: talkProblem() };
}

/** Leaves a part with the server, after a copy of everything. What the screen showed may have changed: whether it can go is seen again. */
export async function passPart(address: string, part: string, say: (label: string) => void) {
  checkLife();
  say('Conferindo com o servidor…');
  // What it says of the comparison has to be about this phone, as it is now.
  await sendToServer(true);
  const passing = (await readPhases(address)).find(phase => phase.passing)?.passing;
  if (!passing) throw new Error('O servidor não pode receber agendas agora. Veja o que ele diz em “Editar pelo computador”.');
  const row = describeParts(await readParts(), passing).find(item => item.part === part);
  if (row?.there) return;
  if (row?.can !== 'pass') throw new Error(passing.wait ?? row?.hint ?? 'Esta agenda não está mais no Life.');
  await sendBackup(address, done => say(done < 1 ? `Guardando uma cópia: ${percent(done)}` : 'Conferindo a cópia…'));
  say('Passando para o servidor…');
  try { await passParts([part]); } catch (error) {
    if (!describeParts(await readParts()).find(item => item.part === part)?.there) throw error;
    throw new Error(`“${row.name}” já passou, mas o servidor ainda não confirmou. Ele confirma sozinho assim que responder.`, { cause: error });
  }
}

export async function bringBack(part: string, say: (label: string) => void) {
  say('Trazendo de volta…');
  await takePartsBack([part]);
  if (part !== lifePart) return;
  // From here on nobody else brings the photos of what was said on the computer.
  const address = serverAddress(await readPanelAddress());
  if (address) await exchangeAttachments(address);
}
export const bringAllBack = (say: (label: string) => void) => bringBack(lifePart, say);

/** This phone goes on alone, whatever the server has; `tell`: it answers, and can already know. Gives how many of its changes may not be in Google. */
export async function keepThisPhone(tell: boolean, say: (label: string) => void) {
  say('Trazendo tudo para o celular…');
  const lost = await stayWithPhone();
  // The agendas of the server are read whole again, which can take a while.
  void syncGoogleCalendars().catch(() => undefined);
  if (tell) {
    say('Avisando o servidor…');
    await sendToServer(true);
    if (talkProblem()) await freeServer().catch(() => undefined);
  }
  return lost;
}
