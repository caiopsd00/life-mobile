import { createMeetForGoogleEvent, moveGoogleEventToAgenda, removeGoogleEvent } from '../../core/googleCalendar/eventActions.ts';
import { withSeriesInGoogle } from '../../core/googleCalendar/seriesFirst.ts';
import { holdSending, releaseSending, requireAgendaRead, sendQueuedGoogleCreation, stopGoogleCreation, syncGoogleCalendars, undoSeriesChange } from '../../core/googleCalendar/sync.ts';
import { googleActions, type PageAction, storageActions } from '../../core/protocol/pageActions.ts';
import * as db from '../../core/storage/index.ts';

/** How a page lets go of what it held: the hold itself stays here, where what waits is sent. */
const held = new Map<string, () => boolean>();
const google: Record<typeof googleActions[number], (...args: never[]) => unknown> = {
  sendQueuedGoogleCreation, syncGoogleCalendars, requireAgendaRead, undoSeriesChange, stopGoogleCreation, removeGoogleEvent, moveGoogleEventToAgenda, createMeetForGoogleEvent,
  withSeriesInGoogle, releaseSending,
  holdSending: (hold: string) => { held.set(hold, holdSending()); },
  letGo: (hold: string) => { const letGo = held.get(hold); held.delete(hold); return !!letGo?.(); },
};
/** Everything the page and the phone can ask to be done here, and nothing else. */
const actions = { ...google, ...Object.fromEntries(storageActions.map(name => [name, db[name]])) } as Record<PageAction, (...args: unknown[]) => unknown>;

/** What was asked, by its name. */
export function actionNamed(name: string) {
  if (!Object.hasOwn(actions, name)) throw new Error('O servidor não conhece este pedido. Atualize a página.');
  return actions[name as PageAction];
}
