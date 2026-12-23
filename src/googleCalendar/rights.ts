import type { Calendar, Entry } from '../model';
import { isWorkspaceAccount } from './create';
import type { GoogleEvent } from './types';

/** What Google lets the user change in an event. Every screen and the Assistant ask here. */

/** How much an account can do in an agenda, from Google's access role. */
export const calendarAccessRank = (role?: string) => {
  switch (role) {
    case 'owner': return 4;
    case 'writer': return 3;
    case 'writerWithoutPrivateAccess': return 2;
    case 'reader': return 1;
    default: return 0;
  }
};
export const calendarCanEdit = (rank: number) => rank >= 2;

type Owners = (string | null | undefined)[];

/**
 * Whether this agenda organizes the event. `owners` are its addresses (its Google id and the account that writes to it),
 * compared with the organizer when Google did not say whether the organizer is this agenda.
 */
function organizesEvent(details: Pick<GoogleEvent, 'organizer'> | undefined, owners: Owners) {
  const organizer = details?.organizer;
  return !organizer?.email || !!organizer.self || owners.some(owner => owner?.toLowerCase() === organizer.email!.toLowerCase());
}

/**
 * Whether the user may change the event's own fields (title, description, place, date, time and repetition), as Google
 * Agenda allows: when this agenda organizes the event, or when its organizer let guests modify it. A locked copy changes
 * nothing.
 */
export const googleEventEditable = (details: Pick<GoogleEvent, 'organizer' | 'guestsCanModify' | 'locked'> | undefined, owners: Owners) =>
  !details?.locked && (!!details?.guestsCanModify || organizesEvent(details, owners));

/** As in Google Agenda, only who organizes a series divides it or ends it earlier. */
export function assertOrganizes(details: Pick<GoogleEvent, 'organizer'> | undefined, owners: Owners) {
  if (!organizesEvent(details, owners)) throw new Error('Só quem organiza esta série muda este e os eventos seguintes de uma vez. Escolha este evento ou todos os eventos.');
}

/** Why the event's own fields cannot change, in the words the Life shows; nothing when they can. */
export function googleEditBlock(details: Pick<GoogleEvent, 'organizer' | 'guestsCanModify' | 'locked'> | undefined,
  owners: Owners) {
  if (googleEventEditable(details, owners)) return undefined;
  if (details?.locked) return 'O Google Agenda travou este evento: título, data, horário, local, descrição e repetição não mudam.';
  const organizer = details?.organizer?.displayName || details?.organizer?.email;
  return `No Google Agenda, só quem organiza este evento${organizer ? ` (${organizer})` : ''} muda título, data, horário, local, descrição, `
    + 'repetição, disponibilidade, visibilidade e videochamada. Você muda sua resposta, as notificações, a cor e as preferências do Life.';
}

/** The same reason without who organizes the event: what goes to the Assistant's model names nobody. */
export const withoutOrganizer = (reason: string) => reason.replace(/(quem organiza este evento) \(.*\)(?= muda título)/, '$1');

type AgendaAddresses = Pick<Calendar, 'googleWriteAccount' | 'googleSource'>;
const ownersOf = (entry: Pick<Entry, 'googleSource'>, calendar?: AgendaAddresses) =>
  [calendar?.googleWriteAccount, calendar?.googleSource ?? entry.googleSource];

/** The same, for a commitment of a Google agenda. */
export const entryEditBlock = (entry: Pick<Entry, 'googleDetails' | 'googleSource'>, calendar?: AgendaAddresses) =>
  entry.googleSource ? googleEditBlock(entry.googleDetails, ownersOf(entry, calendar)) : undefined;

/** What the editor allows in a commitment, from the agenda it is in. */
export function editingRights(entry: Entry, calendar: Calendar | undefined) {
  // In an agenda the Life can write to, everything editable also changes in Google.
  const writable = !!entry.googleSource && !!calendar?.googleWritable;
  const block = writable ? entryEditBlock(entry, calendar) : undefined;
  // Google lets only the organizer change guests and the agenda; a guest answers the invitation.
  const organizes = organizesEvent(entry.googleDetails, ownersOf(entry, calendar));
  return {
    writable, organizes,
    /** Why title, dates and the rest stay as they are, for a guest without permission to modify or a locked event. */
    block,
    /** Google's fields do not change here: the agenda does not receive changes or Google keeps them from the user. */
    locked: !!entry.googleSource && (!writable || !!block),
    /** To another agenda of the same account, as in Google Agenda; a series moves whole. */
    movable: writable && organizes && !entry.googlePending && entry.kind === 'event' && !entry.icalParentId,
    /** Google sometimes sends part of the list, which is never sent back. */
    guests: writable && organizes && !entry.googleDetails?.attendeesOmitted,
  };
}

/** Why an out-of-office block cannot go to this agenda: Google takes it only in a work account's main agenda, created by that account itself. */
export function outOfOfficeBlock(calendar: Calendar) {
  const account = calendar.googlePrimaryAccount;
  if (!account) return 'O Google só aceita Fora do escritório na agenda principal da conta de trabalho. Em Agendas, marque essa agenda como “Afetada pelo Fora do escritório”.';
  if (!isWorkspaceAccount(account)) return `O Fora do escritório do Google só existe em contas de trabalho, e esta agenda é de ${account}.`;
  if (!calendar.googlePrimaryWritable) {
    return `O Google só aceita o Fora do escritório criado pela própria conta ${account}. Em Agendas → Google Agenda, conecte essa conta e autorize o envio por ela.`;
  }
}
