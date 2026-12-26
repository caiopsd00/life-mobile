import type * as events from '../core/googleCalendar/eventActions';
import type * as people from '../core/googleCalendar/peopleSearch';
import type * as first from '../core/googleCalendar/seriesFirst';
import type * as sync from '../core/googleCalendar/sync';
import { act } from './server';

/** Takes the place of what talks to Google in the page: it is the server that does it, and by itself it also sends what was saved there. */

export const createMeetForGoogleEvent: typeof events.createMeetForGoogleEvent = (...args) => act('createMeetForGoogleEvent', args);
export const removeGoogleEvent: typeof events.removeGoogleEvent = (...args) => act('removeGoogleEvent', args);
export const moveGoogleEventToAgenda: typeof events.moveGoogleEventToAgenda = (...args) => act('moveGoogleEventToAgenda', args);
export const withSeriesInGoogle: typeof first.withSeriesInGoogle = (...args) => act('withSeriesInGoogle', args);
export const requireAgendaRead: typeof sync.requireAgendaRead = (...args) => act('requireAgendaRead', args);
export const undoSeriesChange: typeof sync.undoSeriesChange = (...args) => act('undoSeriesChange', args);
export const stopGoogleCreation: typeof sync.stopGoogleCreation = (...args) => act('stopGoogleCreation', args);
// A whole sync can take long, and nothing else here has to wait for it.
export const sendQueuedGoogleCreation: typeof sync.sendQueuedGoogleCreation = () => act('sendQueuedGoogleCreation', [], true);
export const syncGoogleCalendars: typeof sync.syncGoogleCalendars = () => act('syncGoogleCalendars', [], true);

/** Asked in its turn, without waiting. Unanswered, the server lets go by itself after a while. Whether something waited is only known there: as if it had. */
const later = (...args: Parameters<typeof act>) => { void act(...args).catch(() => undefined); return true; };
export const holdSending: typeof sync.holdSending = () => {
  const hold = crypto.randomUUID();
  later('holdSending', [hold]);
  return () => later('letGo', [hold]);
};
export const releaseSending: typeof sync.releaseSending = () => later('releaseSending', []);

/** The contacts of Google are only searched on the phone; the guests of other commitments are still suggested. */
export const searchGooglePeople: typeof people.searchGooglePeople = async () => [];
export const findGooglePeople: typeof people.findGooglePeople = async () => [];
export const setGooglePeopleAccess: typeof people.setGooglePeopleAccess = async () => null;
