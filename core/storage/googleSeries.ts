import type * as SQLite from 'expo-sqlite';
import type { GoogleDate, GoogleEvent, GoogleReminder } from '../googleCalendar/types';
import { carriedAsIs, type GoogleCreateBody } from '../googleCalendar/create';
import { googleDescription } from '../googleCalendar/description';
import { guestEmails } from '../model/guests';
import { googleVideoLink } from '../googleCalendar/meet';
import { googleTiming } from '../googleCalendar/projection';
import { assertOrganizes, googleEditBlock } from '../googleCalendar/rights';
import { continuedFrom, endedBefore, excludedLines, googleInstanceId, googleOccurrenceEntryId, movedRule, startAt } from '../googleCalendar/recurring';
import { googleSchedule } from '../googleCalendar/schedule';
import {
  editableGoogleFields, editReachesGoogle, effectiveReminders, googleColor, googleFieldChanges, googleGuestEmails, googleGuestPermissions, guestChange,
  optionalGuestEmails, permissionFields, stageGoogleEdit, withGuestChange, withSeriesPreferences,
} from '../googleCalendar/update';
import { type Entry, eventStatus, type Occurrence, occurrenceStatusKey, type RecurrencePoint, recurrencePointFor, repeats, sameDays } from '../model';
import { civil, dayDiff } from '../model/dates';
import { settleEdit, startsElsewhere, withRingsBack } from '../model/edits';
import { scheduleRepeat } from '../model/icalSchedule';
import { keepsDays, maxRangeOccurrences, occurrenceDraft, planRecurringChange, rangeEdit, type RecurringAction, recurringRange } from '../model/recurringEvents';
import { moveDays, takeOver } from '../shared/takenOver';
import { database, writeTransaction } from './connection';
import { deleteEntryRow, readSeries, sameRecord, updateEntryBody } from './entryRows';
import { googleWriteAccess } from './googleAccess';
import { queueCreation } from './googleCreations';
import { writeGoogleEntry } from './googleEntries';
import { changedInSync, storedGoogleEvent } from './googleEventRows';
import { waitingOccurrences, withoutOccurrences } from './googleWaiting';
import { drawnPoint, googleStartMs, newRuleLeavesOut, pointMs, repeatHas, rulesAhead, startsSeries } from './seriesPoints';

/** A Google series open for a change, checked against what the screen showed. */
type OpenSeries = {
  db: SQLite.SQLiteDatabase; action: RecurringAction; series: Entry; edited: Entry;
  /** The occurrences Google keeps apart, and whether the change was made on one of them. */
  children: Entry[]; child: boolean;
  /** Google's own copy of the series, and why the account may not change its fields, if so. */
  remote: GoogleEvent; blocked?: string;
  defaults: GoogleReminder[]; sender: string;
};

/**
 * A change to a Google series, made as Google Agenda makes it. "This event" turns the occurrence into an exception
 * of the series; "this and following" ends the series before the occurrence and creates a new one from it;
 * "all events" changes the series itself. Returns whether something waits to be sent to Google.
 */
export async function changeGoogleSeries(db: SQLite.SQLiteDatabase, action: RecurringAction) {
  const open = await openSeries(db, action);
  const { series, edited, child, blocked } = open;
  const { original, occurrence, scope } = action;
  if (scope === 'until') return changeRange(open);
  if (scope === 'this' && child) {
    // An occurrence Google already keeps apart changes on its own.
    return writeGoogleEntry(db, settleEdit(original, { ...edited, frequency: original.frequency, interval: original.interval, weekdays: original.weekdays, until: original.until }));
  }
  const cut = child ? original.recurrenceId : occurrence && recurrencePointFor(occurrence);
  // From the first occurrence, "this and following" is the whole series, and a change that exists only in the Life
  // (alarms, Timeline, status) does not split the series in Google: both change the series itself. A guest cannot
  // split the organizer's series either: the change then goes to the user's settings on all of it.
  if (scope === 'all' || scope === 'following' && (blocked || cut !== undefined && startsSeries(series, cut)
    || !editReachesGoogle(shownOccurrence(open), edited, true))) return changeWholeSeries(open);
  if (cut === undefined) throw new Error('Abra a ocorrência que você quer alterar.');
  if (scope === 'this') {
    await addException(open, cut, occurrence, settleEdit(shownOccurrence(open), edited));
    await excludeOccurrences(open, [cut]);
    return true;
  }
  assertOrganizes(open.remote, [open.sender, series.googleSource]);
  return splitSeries(open, cut);
}

/**
 * How many days changed or deleted on their own would go back to being like the others: Google starts them over when the whole
 * series goes to another time or day. The ones that still wait in the Life go after it, and stay as they are.
 */
export async function daysStartingOver(action: RecurringAction) {
  const { series, original, occurrence, scope, edited } = action;
  const cut = original.id !== series.id ? original.recurrenceId : occurrence && recurrencePointFor(occurrence);
  if (!series.googleSource || !edited || scope !== 'all' && !(scope === 'following' && cut !== undefined && startsSeries(series, cut))) return 0;
  const db = await database();
  const { remote } = await storedGoogleEvent(db, series.googleSource, series.googleEventId);
  const next = remote && planRecurringChange({ ...action, scope: 'all', newId: undefined }, []).updates.find(entry => entry.id === series.id);
  if (!next || !repeats(next)) return 0;
  const start = ({ allDay, startDay, startTime, zone }: Pick<Entry, 'allDay' | 'startDay' | 'startTime' | 'zone'>) => [startDay, ...(allDay ? [] : [startTime, zone])].join();
  // Already on its way there, or back to where Google has it.
  if (start(next) === start(series)) return 0;
  const timing = googleTiming(remote, series.zone);
  if (start(next) === start(timing)) return 0;
  const apart = await db.getAllAsync<{ status: string; at: string | null }>(`SELECT json_extract(body, '$.status') AS status, json_extract(body, '$.originalStartTime') AS at
    FROM google_events WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`, series.googleSource, remote.id);
  return apart.filter(({ status, at }) => {
    if (status !== 'cancelled') return true;
    // One deleted after the end of a series cut short does not come back.
    const when = JSON.parse(at ?? 'null') as GoogleDate | null;
    const point = when?.date ?? googleStartMs(when ?? undefined);
    return point !== undefined && repeatHas({ ...series, ...timing, recurrenceShift: undefined }, point);
  }).length;
}

async function openSeries(db: SQLite.SQLiteDatabase, action: RecurringAction): Promise<OpenSeries> {
  const { series, original, edited } = action;
  if (!edited) throw new Error('Exclua eventos do Google pelo Google Agenda.');
  const { entries, master, children } = await readSeries(db, series.id, series.googleSource!);
  if (!sameRecord(master, series) || !sameRecord(entries.find(entry => entry.id === original.id), original)) throw changedInSync();
  const access = await googleWriteAccess(db, series.googleSource!);
  if (!access) throw new Error('Esta agenda do Google não recebe alterações do Life.');
  const { remote } = await storedGoogleEvent(db, series.googleSource, series.googleEventId);
  if (!remote) throw changedInSync();
  // A guest's copy, or a locked one, keeps the series' own fields as Google keeps them.
  const blocked = googleEditBlock(remote, [access.email, series.googleSource]);
  const open = { db, action, series, edited, children, child: original.id !== series.id, remote, blocked, defaults: access.defaults, sender: access.email };
  const shown = shownOccurrence(open);
  if (blocked && googleFieldChanges(shown, { ...shown, ...editableGoogleFields(edited) })) throw new Error(blocked);
  return open;
}

/** The occurrence as the editor showed it before the change. */
const shownOccurrence = ({ action, series, child }: Pick<OpenSeries, 'action' | 'series' | 'child'>) =>
  occurrenceDraft(action.original, action.occurrence, child ? series : undefined);

async function changeWholeSeries(open: OpenSeries) {
  const { db, action, series, edited, children } = open;
  const next = planRecurringChange({ ...action, scope: 'all', newId: undefined }, children).updates.find(entry => entry.id === series.id);
  // Google takes its own fields to the occurrences it keeps apart; the Life takes the alarms and its other settings. Saving
  // "all events" without a change brings them all to what the open one shows.
  const opened = shownOccurrence(open);
  const unchanged = Object.entries(edited).every(([key, value]) => JSON.stringify(value) === JSON.stringify(opened[key as keyof Entry]));
  const shown = unchanged ? undefined : opened;
  const settled = (entry: Entry) => startsElsewhere(opened, edited) ? withRingsBack(entry) : entry;
  for (const child of children) await updateEntryBody(db, { ...settled(withSeriesPreferences(child, edited, shown)),
    ...(child.id === action.original.id ? { status: edited.status } : {}) });
  if (!keepsDays(action)) moveDays(series.id);
  return writeGoogleEntry(db, settled(withSeriesPreferences(next ?? series, edited, shown)));
}

/** Google has no "until" choice: each occurrence changes on its own, as "this event" would, and the series stays one. */
async function changeRange(open: OpenSeries) {
  const { db, action, edited, children } = open;
  const items = recurringRange(action, children);
  if (items.length > maxRangeOccurrences) throw new Error(`Escolha um período com até ${maxRangeOccurrences} ocorrências. Este tem ${items.length}.`);
  const shown = shownOccurrence(open);
  // A change that exists only in the Life (alarms, Timeline, status) changes the series, as "this and following" does.
  if (!editReachesGoogle(shown, edited, true)) return changeWholeSeries(open);
  const { apply, changed } = rangeEdit(shown, edited);
  if (!changed) return false;
  for (const item of items) {
    if (item.child) await writeGoogleEntry(db, settleEdit(item.child, apply(item.child)));
    else await addException(open, item.point, item.occurrence, settleEdit(item.draft, apply(item.draft)));
  }
  const drawn = items.filter(item => !item.child).map(item => item.point);
  if (drawn.length) await excludeOccurrences(open, drawn);
  return true;
}

/** An occurrence the series draws becomes an exception of it, as "this event" in Google Agenda. */
async function addException({ db, series, remote, blocked, defaults }: OpenSeries, cut: RecurrencePoint, drawn: Occurrence | undefined, edit: Entry) {
  const id = googleOccurrenceEntryId(series.calendarId!, remote, cut);
  const key = drawn && occurrenceStatusKey(drawn);
  const single = (entry: Entry): Entry => ({ ...entry, id, frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined,
    monthlyWeek: undefined, skipDay: '', icalSchedule: undefined, icalSeries: undefined, icalParentId: series.id, recurrenceId: cut,
    recurrenceShift: undefined, recurrenceRange: undefined, status: eventStatus(entry, key), occurrenceStatuses: undefined, completed: [],
    googleEventId: googleInstanceId(remote.id, cut), googlePush: undefined });
  const { entry, pushed } = stageGoogleEdit(single(occurrenceDraft(series, drawn)), single(edit), { writable: true, defaults, remote, blocked });
  if (!pushed) throw new Error('Numa ocorrência de uma série do Google, mude título, data, horário, local, descrição, notificações ou cor. As preferências do Life valem para todos os eventos.');
  const saved = await db.runAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING',
    entry.id, entry.calendarId, JSON.stringify(entry));
  if (!saved.changes) throw changedInSync();
}

/** The series stops showing those occurrences; the next sync brings Google's version of all of them. */
async function excludeOccurrences({ db, series }: OpenSeries, points: RecurrencePoint[]) {
  await updateEntryBody(db, withoutOccurrences(series, points));
}

/** The series ends before the occurrence, in the Life now and in Google once the new one with the changes, which goes on from it, is there. */
async function splitSeries(open: OpenSeries, cut: RecurrencePoint) {
  const { db, action, series, edited, children, remote } = open;
  if (!action.newId) throw new Error('Não foi possível criar o trecho seguinte da série.');
  const { updates } = planRecurringChange(action, children);
  const ended = updates.find(entry => entry.id === series.id);
  const next = updates.find(entry => entry.id === action.newId);
  if (!ended || !next) return false;
  const { problem: _problem, blocked: _blocked, notify, ...pending } = series.googlePush ?? {};
  const { recurrence, start } = rulesAhead(series, remote);
  await updateEntryBody(db, { ...ended, googlePush: { ...pending, ...(edited.googleNotify ?? notify ? { notify: true } : {}),
    fields: { ...pending.fields, recurrence: endedBefore(recurrence, drawnPoint(series, cut), start) }, after: [...(pending.after ?? []), action.newId] } });
  // Its exceptions after the cut end with it.
  const over = children.flatMap(({ id, recurrenceId }) => recurrenceId !== undefined && pointMs(recurrenceId) >= pointMs(cut) ? [id] : []);
  for (const id of over) await deleteEntryRow(db, id);
  if (keepsDays(action)) takeOver(next.id, [series.id, ...over]);
  await queueContinuation(open, next, cut);
  return true;
}

/** The part of a split series from the occurrence on: a new Google series, created by the Life. */
async function queueContinuation(open: OpenSeries, next: Entry, cut: RecurrencePoint) {
  const { series, edited } = open;
  const { start, end, recurrence: ownRule = [] } = googleSchedule({ ...next, ...occurrenceDates(edited) });
  // A repetition chosen now starts over, unless it only ends elsewhere; otherwise the plan keeps the reach of the old one, which goes on from the cut.
  const recurrence = next.recurrenceRange ? await continuedRule(open, cut, start)
    : onlyEndsElsewhere(open, next) ? [...ownRule, ...(await continuedRule(open, cut, start)).filter(line => /^EXDATE/i.test(line))] : ownRule;
  // The series as the Life shows it, with what it still has to send.
  await queueFromSeries(open, series, edited, { ...next, ...(next.recurrenceRange || recurrence.length > 1 ? googleTiming({ start, end, recurrence }, series.zone) : {}) },
    { start, end, recurrence });
}

/** A new Google event made of part of a series, with what it keeps from the `source` it was shown with. */
async function queueFromSeries({ db, remote, defaults, sender }: Pick<OpenSeries, 'db' | 'remote' | 'defaults' | 'sender'>, source: Entry, edited: Entry, entry: Entry,
  schedule: Partial<GoogleCreateBody> = {}) {
  const { googleSource: _source, googleEventId: _event, googleDetails: _details, googlePush: _push, googleCreated: _created,
    googleMeetStatus: _meet, icalParentId: _parent, recurrenceId: _point, ...creation } = entry;
  const shown = source.googleDetails ?? { ...remote, reminders: effectiveReminders(remote.reminders, defaults) };
  // It keeps the series' Google color, unless another one was chosen now.
  const colorId = edited.googleColorChoice !== undefined ? edited.googleColorChoice ?? undefined : shown.colorId;
  // Google's e-mail reminders go on too, unless the edit chose others.
  const emailReminders = creation.emailReminders ?? shown.reminders.flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []);
  await queueCreation(db, { ...creation, recurrenceRange: undefined, recurrenceShift: undefined, color: googleColor(colorId) ?? creation.color,
    googleAlertOverride: false, emailReminders },
  { inviteEmail: sender, schedule: { ...schedule, ...(colorId ? { colorId } : {}), ...carriedOver(remote, shown, edited) } });
}

/**
 * An occurrence changed on its own that the new repetition does not have, or that existed only in one replaced, or taken back, before Google
 * got it: Google would never find it. It goes as an event of its own, equal to what the Life shows.
 */
export async function releaseLostOccurrences(sourceId: string) {
  if (!(await waitingOccurrences(await database(), sourceId)).length) return;
  await writeTransaction(async db => {
    const access = await googleWriteAccess(db, sourceId);
    if (!access) return;
    const read = async (id: string) => {
      const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
      return row ? JSON.parse(row.body) as Entry : undefined;
    };
    for (const { id, seriesId, point } of await waitingOccurrences(db, sourceId)) {
      const [series, lost] = [await read(seriesId), await read(id)];
      if (!series || !lost || !(lost.googlePush?.orphan ? !repeatHas(series, point) : newRuleLeavesOut(series, point))) continue;
      const { remote } = await storedGoogleEvent(db, sourceId, series.googleEventId);
      if (!remote) continue;
      // Still in the repetition Google has, it goes there as a day of the series, unless the series also moves: Google would start it over.
      const { fields, blocked } = series.googlePush ?? {};
      const moves = !blocked && !!fields?.start && googleStartMs(fields.start) !== googleStartMs(remote.start);
      if (!moves && repeatHas({ ...series, ...googleTiming(remote, series.zone), recurrenceShift: undefined }, point)) continue;
      const own = { ...lost, id: `${id}-${Date.now()}` };
      try { await queueFromSeries({ db, remote, defaults: access.defaults, sender: access.email }, lost, { ...lost, googleNotify: lost.googlePush?.notify }, own); }
      // One that cannot go as an event stays in the Life, and does not hold back the rest of the agenda.
      catch { continue; }
      await deleteEntryRow(db, id);
      takeOver(own.id, [id]);
    }
  });
}

/** Whether the repetition chosen for the new part has the days the series already had. */
function onlyEndsElsewhere(open: OpenSeries, next: Entry) {
  const { series, edited } = open;
  const rule = scheduleRepeat(series.icalSchedule);
  const moved = dayDiff(civil(edited.startDay), civil(shownOccurrence(open).startDay))
    + (series.recurrenceShift ? dayDiff(civil(series.startDay), civil(series.recurrenceShift.dates.startDay)) : 0);
  return !!rule && sameDays({ ...series, ...rule }, next, moved);
}

/** The rules of a series for its new part, which now starts at `start`. The days deleted from it after the cut stay out. */
async function continuedRule({ db, series, remote }: OpenSeries, cut: RecurrencePoint, start: GoogleDate) {
  const { start: from, recurrence } = rulesAhead(series, remote);
  const deleted = (await db.getAllAsync<{ at: string }>(`SELECT json_extract(body, '$.originalStartTime') AS at FROM google_events WHERE source_id = ?
    AND json_extract(body, '$.recurringEventId') = ? AND json_extract(body, '$.status') = 'cancelled'`, series.googleSource!, remote.id)).flatMap(row => {
    const at = JSON.parse(row.at ?? 'null') as GoogleDate | null;
    const point = at?.date ?? googleStartMs(at ?? undefined);
    return point !== undefined && pointMs(point) >= pointMs(cut) ? [drawnPoint(series, point)] : [];
  });
  const first = drawnPoint(series, cut);
  return movedRule([...continuedFrom(recurrence, first, from), ...excludedLines(deleted, from)], startAt(first, from), start);
}

/**
 * What the new part of a split series keeps from Google, as Google Agenda does: guests (not invited again), the video
 * call, attachments, visibility and availability, its type and what other apps wrote in it. A partial guest list is not
 * copied, so nobody is dropped by mistake.
 */
function carriedOver(event: GoogleEvent, shown: Pick<GoogleEvent, 'attendees' | 'attendeesOmitted' | 'guestsCanModify' | 'guestsCanInviteOthers' | 'guestsCanSeeOtherGuests'>,
  edited: Entry): Partial<GoogleCreateBody> {
  // Guests changed in this edit go to the new part; they are e-mailed only if the user chose to.
  const chosen = withGuestChange(shown.attendees, guestChange(shown.attendees, guestEmails(edited.googleGuests ?? googleGuestEmails(shown.attendees).join(',')),
    edited.optionalGuests ?? optionalGuestEmails(shown.attendees)));
  const attendees = shown.attendeesOmitted ? [] : chosen.flatMap(({ email, displayName, optional, resource, responseStatus, comment, additionalGuests }) =>
    email ? [{ email, displayName, optional, resource, responseStatus, comment, additionalGuests }] : []);
  const attachments = event.attachments?.filter(item => item.fileUrl);
  return {
    ...(attendees.length ? { attendees, ...(edited.googleNotify ? {} : { quietGuests: true as const }) } : {}),
    // The Life shows only a video call; one by phone was not taken out by leaving that empty.
    ...carriedAsIs(event, !!edited.meeting || !googleVideoLink(event), edited.allDay),
    ...(attachments?.length ? { attachments } : {}),
    description: googleDescription(edited.description, event.description, edited.googleDetails?.description),
    // Availability and visibility as the edit leaves them; Google's "confidential" has no other form in the Life.
    visibility: event.visibility === 'confidential' && edited.visibility === 'private' ? 'confidential' : edited.visibility,
    transparency: edited.busy ? 'opaque' : 'transparent',
    ...permissionFields({ modify: false, invite: true, seeList: true }, edited.guestPermissions ?? googleGuestPermissions(shown)),
  };
}

const occurrenceDates = (entry: Entry) => ({ startDay: entry.startDay, endDay: entry.endDay, startTime: entry.startTime,
  endTime: entry.endTime, allDay: entry.allDay, zone: entry.zone });
