import { googleAllDayOffsets, editReachesGoogle, googleGuestEmails } from '../googleCalendar/update';
import { editingRights, entryEditBlock } from '../googleCalendar/rights';
import { entryAlerts, type Calendar, type Entry } from '../model';
import type { RecurringScope } from '../model/recurringEvents';
import { errorMessage } from '../shared/text';

/** What the Assistant may do to a commitment that is in Google. */

/** What the Life changes in a Google event: alerts and color also change in Google; the rest only changes in Google Calendar. */
const localFields = ['notificationOffsets', 'wake', 'alarmOffset', 'alarms', 'status', 'color', 'attendance', 'includeInTimeline'];
const textFields = ['title', 'location', 'description'];
const timingFields = ['startDay', 'endDay', 'startTime', 'endTime', 'durationMinutes', 'allDay'];
const repeatFields = ['frequency', 'interval', 'weekdays', 'until'];

/**
 * The fields of a Google event a proposal may change. In an agenda the Life can write to, also Google's own fields, as in the
 * editor; a whole series takes only text changes here, since its dates follow Google's own rule.
 */
export function googleEditableFields(entry: Entry, writable: boolean, blocked: boolean, occurrence = !!entry.icalParentId) {
  if (!writable || blocked) return localFields;
  if (occurrence) return [...localFields, ...textFields, ...timingFields];
  if (entry.icalSeries) return [...localFields, ...textFields];
  return [...localFields, ...textFields, ...timingFields, ...repeatFields];
}

export const sendsToGoogle = (calendar?: Calendar) => !!calendar?.googleSource && !!calendar.googleWritable;

/** Google counts the notices of a whole day back from midnight: a later one goes to the day before, as the editor does. */
export const withGoogleDayNotices = (entry: Entry, calendar?: Calendar): Entry =>
  entry.allDay && entryAlerts(entry, calendar).notification ? { ...entry, offsets: googleAllDayOffsets(entry) } : entry;

/** Whether a change is only of the status. A Google series keeps the one of each day in the Life, without a day apart in Google. */
export const onlyStatus = (changes: Record<string, unknown> = {}) => changes.status != null && Object.keys(changes).every(key => key === 'status' || changes[key] == null);

/** Why the Assistant does not do this to a commitment of Google found by name or day; nothing when it is one day of a series and can be done. */
export function googleOccurrenceBlock({ target, series, calendar, scope, changes, detail, draft }: {
  target: Entry; series: Entry; calendar?: Calendar; scope?: RecurringScope;
  /** What an edit asks for, over the occurrence as it is, and how it would be. */
  changes?: Record<string, unknown>; detail: Entry; draft?: Entry;
}): string | undefined {
  const apart = target.id !== series.id;
  if (!apart && !series.icalSeries && series.frequency === 'none') return 'Este compromisso é do Google Agenda. Edite ou exclua pela Agenda do Life ou pelo Google.';
  if (target.googlePending || series.googlePending) return 'Esta série ainda está indo para o Google. Espere o envio e tente de novo.';
  if (!sendsToGoogle(calendar)) return 'Esta agenda do Google não recebe alterações do Life.';
  if (scope && scope !== 'this') return 'Em séries do Google, o Assistente muda ou exclui um dia de cada vez. Escolha “Este evento”, ou mude a série pela Agenda.';
  if (!changes) return;
  const block = entryEditBlock(detail, calendar);
  const allowed = googleEditableFields(target, true, !!block, true);
  if (Object.keys(changes).some(key => changes[key] != null && !allowed.includes(key))) {
    return block ?? 'Num dia de uma série do Google, o Assistente muda título, data, horário, local, descrição, notificações, cor e status.';
  }
  try {
    // What stays only in the Life belongs to the whole series, until Google keeps this day apart.
    if (draft && !editReachesGoogle(detail, draft, true) && !apart && !onlyStatus(changes)) return 'Esta mudança fica só no Life e vale para a série toda. Faça pela Agenda.';
  } catch (error) { return errorMessage(error, 'O Google não aceita esta mudança.'); }
}

/** Who Google can e-mail about this, asked before it goes, as in the editor. `draft`: how an edit leaves it. */
export function guestsToAsk(detail: Entry, calendar?: Calendar, draft?: Entry) {
  if (draft && (!editingRights(detail, calendar).organizes || !editReachesGoogle(detail, draft, true))) return [];
  return googleGuestEmails(detail.googleDetails?.attendees).filter(email => email.toLowerCase() !== calendar?.googleWriteAccount?.toLowerCase());
}
