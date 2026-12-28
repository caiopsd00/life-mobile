import { readPanelAddress } from '../airDomo/address';
import { cancelDecoration, type RemovedDecoration } from '../airDomo/panelApi';
import { device } from '../device';
import { duplicateEntry, reopened } from '../editor/duplicateEntry';
import { createMeetForGoogleEvent, moveGoogleEventToAgenda, removeGoogleEvent } from '../googleCalendar/eventActions';
import { entryEditBlock } from '../googleCalendar/rights';
import { withSeriesInGoogle } from '../googleCalendar/seriesFirst';
import { holdSending, releaseSending, sendQueuedGoogleCreation, stopGoogleCreation, undoSeriesChange } from '../googleCalendar/sync';
import { withoutEdit } from '../googleCalendar/update';
import { settleEdit } from '../model/edits';
import { editImportedTiming } from '../model/icalSchedule';
import { type Calendar, type Entry, type RecurrencePoint, recurrencePointFor } from '../model';
import { occurrenceDraft, type RecurringAction, recurringOccurrence, type RecurringScope, type Shift, shiftEntry } from '../model/recurringEvents';
import type { AskedOrder } from '../protocol/alarmOrders';
import { ownMessage } from '../shared/text';
import * as db from '../storage';

/** How long an answer waits to hear whether the other device gave one first. */
const hearsFirst = 8000;
export type MovedEvent = { event: Entry; apart?: Entry };
/**
 * The way back from a change to a series. `leave`: it is no longer offered, and what waited for that goes to Google. `along`, here and in
 * the actions: what the alarms do with it, where they are of another device.
 */
export type SeriesUndo = { undo: (along?: AskedOrder[]) => Promise<Undone>; leave: () => void };
type Undone = db.Undone;
type SeriesChange = { toGoogle: boolean; changes: db.RecordChange[] };

/** What the editor, the review and the Agenda's drag do to a commitment: in the Life, or in Google first when Google owns it. */
export function recordActions({ write, refresh, reload, calendars, sendOutbox, syncNow, seriesContinued }: {
  /** Saves, reads the agenda again and sends the new plan of alerts to Android. */
  write: (job: () => Promise<unknown>) => Promise<void>;
  /** Only reads the agenda again: `refresh` in the background, `reload` before going on. */
  refresh: () => void; reload: () => Promise<unknown>;
  calendars: Calendar[];
  sendOutbox: () => void; syncNow: () => void;
  /** "This and following" ended a series and continued it in a new one; undone, the new one goes on in the series. */
  seriesContinued: (id: string, newId: string) => void;
}) {
  /** Saves a record; notifications or a color changed in a Google event leave for Google right away. */
  const save = async (entry: Entry, original?: Entry, along?: AskedOrder[]) => {
    if (await db.saveEntry(entry, original, along)) sendOutbox();
  };
  /** That it is off, for a decoration that stays in the revenue: nothing depends on the panel hearing it. */
  const tellStays = (decoration: RemovedDecoration) => void readPanelAddress().then(address => cancelDecoration(address, decoration)).catch(() => undefined);
  /** Deleting part of a Google series goes to Google first, so it does not come back. */
  const deletesInGoogle = (action: RecurringAction) => !action.edited && !!action.series.googleSource;
  const changeSeries = (action: RecurringAction, done?: () => Promise<void>) => write(async () => {
    if (action.scope === 'following' && action.newId) seriesContinued(action.series.id, action.newId);
    if (deletesInGoogle(action)) {
      const current = await withSeriesInGoogle(action);
      await removeGoogleEvent(current.original.id, current, action.notify);
    }
    else if (await db.changeRecurringEvent(action)) sendOutbox();
    await done?.();
  });
  /**
   * Makes a change to a series and gives the way back. Until it is taken or left, nothing goes to Google: there, the days started
   * over and the e-mails sent would not come back. `settle` runs before the new plan of alerts goes to Android.
   */
  const withUndo = async (change: () => Promise<SeriesChange>, settle: (changes: db.RecordChange[]) => Promise<void>,
    moveBack?: () => Promise<unknown>): Promise<SeriesUndo | undefined> => {
    const letGo = holdSending();
    let made: SeriesChange | undefined;
    let open = true;
    const leave = () => {
      if (!open) return;
      open = false;
      if (letGo() || made?.toGoogle) sendOutbox();
    };
    try {
      await write(async () => {
        made = await change();
        await settle(made.changes);
      });
    } catch (error) {
      leave();
      throw error;
    }
    if (!made?.changes.length && !moveBack) { leave(); return; }
    const changes = made?.changes ?? [];
    return { leave, async undo(along) {
      open = false;
      let undone: Undone = 'undone';
      try { if (changes.length || along?.length) await write(async () => { undone = await undoSeriesChange(changes, along); }); }
      finally { if (letGo() || made?.toGoogle) sendOutbox(); }
      if (undone === 'undone') await moveBack?.();
      return undone;
    } };
  };
  /**
   * Moves a Google event to another agenda in Google, then syncs so the new agenda shows it as Google has it, or to find out where
   * it is if Google did not answer. Gives the event as the move left it, with its occurrence kept apart that started at `point`.
   */
  const moveCalendar = async (id: string, calendarId: string, notify?: boolean, point?: RecurrencePoint): Promise<MovedEvent> => {
    let moved: Partial<MovedEvent> = {};
    // An event goes to another agenda only after what changed in it.
    if (releaseSending()) await sendQueuedGoogleCreation();
    try {
      await write(async () => {
        await moveGoogleEventToAgenda(id, calendarId, notify);
        moved = { event: (await db.loadEntryContext(id)).entry, apart: await db.findOccurrence(id, point) };
      });
    } finally { syncNow(); }
    if (!moved.event) throw new Error('O evento mudou na sincronização. Volte à agenda e abra o evento de novo.');
    return { ...moved, event: moved.event };
  };
  return {
    save,
    moveCalendar,
    /** Changes a series as the editor does; `movedFrom`: the Google agenda it was in, when the same edit has just moved it. */
    async editSeries(action: RecurringAction, settle: (changes: db.RecordChange[]) => Promise<void>, movedFrom?: string, along?: AskedOrder[]) {
      if (deletesInGoogle(action)) { await changeSeries(action, () => settle([])); return; }
      const newId = action.scope === 'following' ? action.newId : undefined;
      if (newId) seriesContinued(action.series.id, newId);
      const back = await withUndo(() => db.trackRecurringChange(action, along), settle,
        movedFrom === undefined ? undefined : () => moveCalendar(action.series.id, movedFrom, action.edited?.googleNotify));
      return back && { ...back, async undo(rings?: AskedOrder[]) {
        const undone = await back.undo(rings);
        if (undone === 'undone' && newId) seriesContinued(newId, action.series.id);
        return undone;
      } };
    },
    /** Sends to Google a series that is only in the Life, with the change made to it. */
    publishSeries: (action: RecurringAction, sending: Parameters<typeof db.queueGoogleSeries>[1], settle: (changes: db.RecordChange[]) => Promise<void>, along?: AskedOrder[]) =>
      withUndo(async () => ({ toGoogle: true, changes: await db.queueGoogleSeries(action, sending, along) }), settle),
    /** A new commitment, not saved yet, equal to the one on screen; `saved` when it was just saved, with the change made to its series, if it has one. */
    async copy(shown: Entry, saved?: { change?: RecurringAction }) {
      const record = saved && await (saved.change ? changedRecord(saved.change) : db.loadEntryContext(shown.id).then(({ entry }) => entry));
      const source = record ? reopened(record, shown) : shown;
      return duplicateEntry(source, device.newId(), await db.loadSeries(source.id));
    },
    /** Takes an edit back: the record returns to how it was before it, in the agenda it was in. True when all but its video call did: Google does not give one back. */
    async undoEdit(before: Entry, edited: Entry, along?: AskedOrder[]) {
      const google = !!(before.googleSource || before.googlePending);
      if (before.googleSource && before.calendarId && edited.calendarId !== before.calendarId) await moveCalendar(before.id, before.calendarId, edited.googleNotify);
      let callGone = false;
      await write(async () => {
        const current = google ? (await db.loadEntryContext(before.id)).entry : undefined;
        // Still waiting to go, the removal only stops.
        callGone = !!current?.googleSource && !!before.meeting && !edited.meeting && current.googlePush?.fields?.conferenceData !== null;
        const back = current ? withoutEdit(current, before, edited) : before;
        await save(callGone ? { ...back, meeting: current!.meeting } : back, edited, along);
      });
      return callGone;
    },
    /** A Google event is deleted in Google first; any other record only in the Life. */
    remove: (entry: Entry, notify?: boolean, decoration?: RemovedDecoration) => write(async () => {
      if (entry.googlePending) throw new Error('Este compromisso ainda está indo para o Google. Espere o envio e tente de novo.');
      // The revenue goes first: without the panel nothing is deleted, and he can try again from the commitment.
      const leaves = decoration && !decoration.counted;
      if (leaves) await cancelDecoration(await readPanelAddress(), decoration);
      try { await (entry.googleSource ? removeGoogleEvent(entry.id, undefined, notify) : db.deleteEntry(entry.id)); }
      catch (error) {
        if (!leaves) throw error;
        throw new Error(`O valor já saiu do faturamento, mas a decoração continua na agenda. Exclua de novo. ${ownMessage(error) ?? ''}`.trim());
      }
      // One that stays in the revenue does not depend on the panel, which only learns that it is off.
      if (decoration?.counted) tellStays(decoration);
    }),
    /**
     * What he said of the money of a decoration deleted in Google Agenda: without the panel, it does not leave the revenue. Gives the
     * way back, or nothing when there is no question any more: answered on the other device, the panel already has what he said there.
     */
    async settleDecoration(removal: db.DecorationRemoval, counted: boolean) {
      const { code } = removal;
      await device.server?.catchUp(hearsFirst);
      if (!(await db.loadDecorationRemovals()).some(asked => asked.code === code)) return;
      if (counted) tellStays({ code, counted });
      else await cancelDecoration(await readPanelAddress(), { code, counted });
      await db.forgetDecorationRemoval(code);
      return async () => {
        if (!counted) await cancelDecoration(await readPanelAddress(), { code, counted: true });
        await db.restoreDecorationRemoval(removal);
      };
    },
    /**
     * Moves a commitment dragged in the Agenda, or only its end, as saving it in the editor would; a series changes in the chosen scope, by `move`. Gives
     * what changed in a commitment that moved alone, for `undoEdit`. When days of a series would go back to being like the others, it only
     * moves if the user is `sure`: before that it gives how many they are.
     */
    async moveTime(item: { entry: Entry; day: string; statusKey?: string }, shift: Shift, scope?: RecurringScope, notify?: boolean, sure = false,
      move: (action: RecurringAction) => Promise<unknown> = changeSeries, along?: AskedOrder[]) {
      const { entry, parent } = await db.loadEntryContext(item.entry.id);
      if (!entry) throw new Error('O compromisso mudou. Confira a agenda e tente de novo.');
      const home = calendars.find(calendar => calendar.id === entry.calendarId);
      if (entry.googleSource && !home?.googleWritable) throw new Error('Esta agenda do Google não recebe alterações do Life.');
      const blocked = entryEditBlock(parent ?? entry, home);
      if (blocked) throw new Error(blocked);
      const told = notify !== undefined ? { googleNotify: notify } : {};
      if (!scope) {
        const edited = { ...settleEdit(entry, editImportedTiming(entry, shiftEntry(entry, shift))), ...told };
        await write(() => save(edited, entry, along));
        return { before: entry, edited };
      }
      const occurrence = parent ? undefined : recurringOccurrence(entry, item.day, item.statusKey);
      const edited = { ...shiftEntry(occurrenceDraft(entry, occurrence, parent), shift), ...told };
      const action = { series: parent ?? entry, original: entry, occurrence, scope, edited, newId: scope !== 'all' ? device.newId() : undefined };
      const days = sure ? 0 : await db.daysStartingOver(action);
      if (days) return days;
      await move(action);
    },
    /** Sends to Google what is only in the Life. */
    async publish(entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean) {
      await db.queueGoogleCreation(entry, addMeet, sendInvites, inviteEmail, quiet);
      refresh();
      sendOutbox();
    },
    cancelPublish: (id: string) => write(() => stopGoogleCreation(id)),
    async createMeet(id: string) {
      await createMeetForGoogleEvent(id, device.newId());
      await reload();
    },
  };
}

/** The record that has the change just made to a series: the series, its new part or the occurrence now kept apart from it. */
async function changedRecord({ series, original, occurrence, scope, newId }: RecurringAction) {
  const read = async (id: string) => (await db.loadEntryContext(id)).entry;
  const part = scope === 'all' ? undefined : scope === 'following' ? newId && await read(newId)
    : original.id !== series.id ? await read(original.id) : occurrence && await db.findOccurrence(series.id, recurrencePointFor(occurrence));
  // In a Google series, a change that is only of the Life goes to the whole of it.
  return part || read(series.id);
}
export type RecordActions = ReturnType<typeof recordActions>;
