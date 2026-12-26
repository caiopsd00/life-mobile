import type { RecurringAction } from '../model/recurringEvents';
import { errorMessage } from '../shared/text';
import * as db from '../storage';
import { queue, writeCredential } from './access';
import { addGoogleMeetConference, deleteGoogleEvent, googleAgendaHas, moveGoogleEvent, patchGoogleEvent } from './api';
import { GoogleCalendarHttpError, googleRefused } from './http';
import { onItsSide } from './itsSide';
import type { GoogleEvent } from './types';

/** What the user does to one Google event that cannot wait for the next sync: it happens in Google first, and then in the Life. */

export const createMeetForGoogleEvent = (entryId: string, requestId: string) => onItsSide(entryId, () => queue(async () => {
  const target = await db.googleMeetTarget(entryId);
  if (!target) throw new Error('Sincronize o evento em uma agenda Google com permissão de escrita e suporte ao Meet.');
  const { accessToken } = await writeCredential(target.email);
  try {
    const event = await addGoogleMeetConference(accessToken, target.sourceId, target.eventId, requestId);
    await db.saveGoogleConference(entryId, target.sourceId, event);
  } catch (error) {
    if (googleRefused(error, 412)) {
      throw new Error('O evento mudou no Google durante a solicitação. Tente criar o Meet novamente.');
    }
    if (googleRefused(error, 400, 401, 403)) {
      throw new Error('O Google recusou o Meet. Confira a permissão de escrita e as regras desta agenda.');
    }
    throw error;
  }
}), 'createMeetForGoogleEvent', entryId, requestId);

/**
 * Deletes a Google event, or the chosen part of a series, in Google right away and then in the Life. Without a
 * connection nothing changes, so a deleted event never comes back with the next sync.
 */
export const removeGoogleEvent = (entryId: string, action?: RecurringAction, notify = false) => onItsSide(entryId, () => queue(async () => {
  const plans = action?.scope === 'until' ? await db.planGoogleRangeDeletion(action) : [await db.planGoogleDeletion(entryId, action)];
  const { accessToken } = await writeCredential(plans[0].email);
  // Each occurrence finishes on its own: if one fails, the ones already deleted stay deleted in both places.
  for (const [index, plan] of plans.entries()) {
    try {
      if (plan.recurrence) {
        const end = () => patchGoogleEvent(accessToken, plan.sourceId, plan.eventId, { recurrence: plan.recurrence }, notify);
        // Without an answer the series may have ended already, with the occurrences changed on their own after it left behind.
        const series = await end().catch(error => { if (error instanceof GoogleCalendarHttpError) throw error; return end(); });
        // The series already ended in Google. If this cleaning stops halfway, the next sync finishes it.
        const cleaned = await dropStrandedOccurrences(accessToken, plan.sourceId, series).then(() => true, () => false);
        await db.finishGoogleDeletion(plan, series, cleaned);
      } else {
        await deleteGoogleEvent(accessToken, plan.sourceId, plan.eventId, notify);
        await db.finishGoogleDeletion(plan);
      }
    } catch (error) {
      // Already gone from Google: the Life only catches up.
      if (googleRefused(error, 404) && !plan.recurrence) { await db.finishGoogleDeletion(plan); continue; }
      const done = plans.length > 1 && index ? ` ${index} de ${plans.length} ocorrências já foram excluídas.` : '';
      if (googleRefused(error, 400, 403)) {
        throw new Error(`O Google recusou a exclusão. Confira a permissão de escrita desta agenda.${done}`);
      }
      if (done) throw new Error(`${errorMessage(error, 'Não foi possível concluir a exclusão.')}${done}`);
      throw error;
    }
  }
}), 'removeGoogleEvent', entryId, action, notify);

/** Moves a Google event, or a whole series, to another agenda of the same account, e-mailing the guests only if asked. */
export const moveGoogleEventToAgenda = (entryId: string, calendarId: string, notify = false) => onItsSide(entryId, () => queue(async () => {
  const plan = await db.planGoogleMove(entryId, calendarId);
  const { accessToken } = await writeCredential(plan.email);
  // Noted first: if there is no answer, or the app stops halfway, the next sync finds out where the event is.
  await db.noteGoogleMove(plan);
  try {
    await moveGoogleEvent(accessToken, plan.sourceId, plan.eventId, plan.destination, notify);
  } catch (error) {
    const refused = googleRefused(error, 400, 403);
    // It can be in the new agenda already: from a try whose answer got lost, or moved there in Google Agenda.
    const arrived = !refused && await googleAgendaHas(accessToken, plan.destination, plan.eventId).catch(() => false);
    if (!arrived) {
      const answered = error instanceof GoogleCalendarHttpError && error.status < 500;
      if (answered) await db.forgetGoogleMove(entryId);
      throw refused ? new Error('O Google recusou a mudança de agenda. Só o organizador muda a agenda, e só de eventos comuns.')
        : answered ? error : new Error('O Google não confirmou a mudança de agenda. O Life confere na próxima sincronização.');
    }
  }
  await db.finishGoogleMove(plan);
}), 'moveGoogleEventToAgenda', entryId, calendarId, notify);

/**
 * After the Life shortens a series in Google, deletes the occurrences of it that had been changed on their own and
 * now fall after its end, as Google Agenda does with "this and following"; Google would keep them as stray copies.
 * Fails when it could not go through all of them; calling it again goes on from there.
 */
export async function dropStrandedOccurrences(token: string, sourceId: string, series: GoogleEvent) {
  const gone: string[] = [];
  try {
    for (const eventId of await db.strandedGoogleExceptions(sourceId, series)) {
      try {
        await deleteGoogleEvent(token, sourceId, eventId);
      } catch (error) {
        // One that Google will not delete stays there: asking again would not change it.
        if (googleRefused(error, 400, 403)) continue;
        if (!googleRefused(error, 404)) throw error;
      }
      gone.push(eventId);
    }
  } finally { await db.cancelStoredGoogleOccurrences(sourceId, gone); }
}
