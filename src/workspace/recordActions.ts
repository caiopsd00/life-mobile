import { randomUUID } from 'expo-crypto';
import { readPanelAddress } from '../airDomo/addressStore';
import { cancelDecoration, type RemovedDecoration } from '../airDomo/panelApi';
import { createMeetForGoogleEvent, moveGoogleEventToAgenda, removeGoogleEvent } from '../googleCalendar/eventActions';
import { entryEditBlock } from '../googleCalendar/rights';
import { withSeriesInGoogle } from '../googleCalendar/seriesFirst';
import { stopGoogleCreation } from '../googleCalendar/sync';
import { withoutEdit } from '../googleCalendar/update';
import { settleEdit } from '../model/edits';
import { editImportedTiming } from '../model/icalSchedule';
import type { Calendar, Entry, RecurrencePoint } from '../model';
import { occurrenceDraft, type RecurringAction, recurringOccurrence, type RecurringScope, shiftEntry } from '../model/recurringEvents';
import { ownMessage } from '../shared/text';
import * as db from '../storage';

export type MovedEvent = { event: Entry; apart?: Entry };

/** What the editor, the review and the Agenda's drag do to a commitment: in the Life, or in Google first when Google owns it. */
export function recordActions({ write, refresh, reload, calendars, sendOutbox, syncNow, seriesContinued }: {
  /** Saves, reads the agenda again and sends the new plan of alerts to Android. */
  write: (job: () => Promise<unknown>) => Promise<void>;
  /** Only reads the agenda again: `refresh` in the background, `reload` before going on. */
  refresh: () => void; reload: () => Promise<unknown>;
  calendars: Calendar[];
  sendOutbox: () => void; syncNow: () => void;
  /** "This and following" ended a series and continued it in a new one. */
  seriesContinued: (id: string, newId: string) => void;
}) {
  /** Saves a record; notifications or a color changed in a Google event leave for Google right away. */
  const save = async (entry: Entry, original?: Entry) => {
    if (await db.saveEntry(entry, original)) sendOutbox();
  };
  /** That it is off, for a decoration that stays in the revenue: nothing depends on the panel hearing it. */
  const tellStays = (decoration: RemovedDecoration) => void readPanelAddress().then(address => cancelDecoration(address, decoration)).catch(() => undefined);
  /** Changes a series; deleting part of a Google series goes to Google first. */
  const changeSeries = (action: RecurringAction, done?: () => Promise<void>) => write(async () => {
    if (action.scope === 'following' && action.newId) seriesContinued(action.series.id, action.newId);
    if (!action.edited && action.series.googleSource) {
      const current = await withSeriesInGoogle(action);
      await removeGoogleEvent(current.original.id, current, action.notify);
    }
    else if (await db.changeRecurringEvent(action)) sendOutbox();
    await done?.();
  });
  /**
   * Moves a Google event to another agenda in Google, then syncs so the new agenda shows it as Google has it, or to find out where
   * it is if Google did not answer. Gives the event as the move left it, with its occurrence kept apart that started at `point`.
   */
  const moveCalendar = async (id: string, calendarId: string, notify?: boolean, point?: RecurrencePoint): Promise<MovedEvent> => {
    let moved: Partial<MovedEvent> = {};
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
    changeSeries,
    moveCalendar,
    /** Takes an edit back: the record returns to how it was before it, in the agenda it was in. True when all but its video call did: Google does not give one back. */
    async undoEdit(before: Entry, edited: Entry) {
      const google = !!(before.googleSource || before.googlePending);
      if (before.googleSource && before.calendarId && edited.calendarId !== before.calendarId) await moveCalendar(before.id, before.calendarId, edited.googleNotify);
      let callGone = false;
      await write(async () => {
        const current = google ? (await db.loadEntryContext(before.id)).entry : undefined;
        // Still waiting to go, the removal only stops.
        callGone = !!current?.googleSource && !!before.meeting && !edited.meeting && current.googlePush?.fields?.conferenceData !== null;
        const back = current ? withoutEdit(current, before, edited) : before;
        await save(callGone ? { ...back, meeting: current!.meeting } : back, edited);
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
    /** What he said of the money of a decoration deleted in Google Agenda: without the panel, it does not leave the revenue. Gives the way back. */
    async settleDecoration(removal: db.DecorationRemoval, counted: boolean) {
      const { code } = removal;
      if (counted) tellStays({ code, counted });
      else await cancelDecoration(await readPanelAddress(), { code, counted });
      await db.forgetDecorationRemoval(code);
      return async () => {
        if (!counted) await cancelDecoration(await readPanelAddress(), { code, counted: true });
        await db.restoreDecorationRemoval(removal);
      };
    },
    /**
     * Moves a commitment dragged in the Agenda, as saving it in the editor would; a series changes in the chosen scope. Gives what
     * changed in a commitment that moved alone, for `undoEdit`. When days of a series would go back to being like the others, it only
     * moves if the user is `sure`: before that it gives how many they are.
     */
    async moveTime(item: { entry: Entry; day: string; statusKey?: string }, shift: number, scope?: RecurringScope, notify?: boolean, sure = false) {
      const { entry, parent } = await db.loadEntryContext(item.entry.id);
      if (!entry) throw new Error('O compromisso mudou. Confira a agenda e tente de novo.');
      const home = calendars.find(calendar => calendar.id === entry.calendarId);
      if (entry.googleSource && !home?.googleWritable) throw new Error('Esta agenda do Google não recebe alterações do Life.');
      const blocked = entryEditBlock(parent ?? entry, home);
      if (blocked) throw new Error(blocked);
      const told = notify !== undefined ? { googleNotify: notify } : {};
      if (!scope) {
        const edited = { ...settleEdit(entry, editImportedTiming(entry, shiftEntry(entry, shift))), ...told };
        await write(() => save(edited, entry));
        return { before: entry, edited };
      }
      const occurrence = parent ? undefined : recurringOccurrence(entry, item.day, item.statusKey);
      const edited = { ...shiftEntry(occurrenceDraft(entry, occurrence, parent), shift), ...told };
      const action = { series: parent ?? entry, original: entry, occurrence, scope, edited, newId: scope !== 'all' ? randomUUID() : undefined };
      const days = sure ? 0 : await db.daysStartingOver(action);
      if (days) return days;
      await changeSeries(action);
    },
    /** Sends to Google what is only in the Life; `series` when it is a change to a whole series. */
    async publish(entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean, series?: RecurringAction) {
      await (series ? db.queueGoogleSeries(series, { addMeet, sendInvites, inviteEmail, quiet }) : db.queueGoogleCreation(entry, addMeet, sendInvites, inviteEmail, quiet));
      refresh();
      sendOutbox();
    },
    cancelPublish: (id: string) => write(() => stopGoogleCreation(id)),
    async createMeet(id: string) {
      await createMeetForGoogleEvent(id, randomUUID());
      await reload();
    },
  };
}
export type RecordActions = ReturnType<typeof recordActions>;
