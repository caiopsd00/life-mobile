import type { RemovedDecoration } from '../airDomo/panelApi';
import type { AlarmActions, AlarmNotice } from '../alarms/alarmActions';
import { willRing } from '../alarms/alarmEdits';
import { restoreSavedAlarms } from '../alarms/alarms';
import { changedNotice } from '../alarms/quiet';
import { device } from '../device';
import { type Entry, eventAlarms } from '../model';
import type { RecurringAction } from '../model/recurringEvents';
import type { AskedOrder } from '../protocol/alarmOrders';
import * as db from '../storage';
import type { RecordActions, SeriesUndo } from './recordActions';

const keptText = { sent: 'Já saiu para o Google Agenda e não volta por aqui.', changed: 'Mudou depois disso e ficou como está.' };

/** What the editor saves, on its own or in a review: each change says so in a notice, with "Desfazer". */
export function recordEdits({ write, records, alarmActions, notify, leaving }: {
  write: (job: () => Promise<unknown>) => Promise<void>; records: RecordActions;
  alarmActions: Pick<AlarmActions, 'editingRings' | 'settlingRings' | 'remove'>; notify: (notice?: AlarmNotice) => void;
  /** Goes around each change that closes the editor, for its draft. */
  leaving: <T>(change: () => Promise<T>) => Promise<T>;
}) {
  const closing = <A extends unknown[], T>(change: (...args: A) => Promise<T>) => (...args: A) => leaving(() => change(...args));
  /** A change to a series that `make` does, with its rings back in Android when it is undone. */
  const withNotice = async (text: string, make: (settle: (changes: db.RecordChange[]) => Promise<void>, along?: AskedOrder[]) => Promise<SeriesUndo | undefined>, action: RecurringAction) => {
    let bringRingsBack: Awaited<ReturnType<AlarmActions['settlingRings']>>;
    const wake = () => restoreSavedAlarms(action.original, action.edited, [action.original.id, action.series.id]);
    const along = await device.alarms?.gather?.(wake);
    const back = await make(async changes => {
      bringRingsBack = await alarmActions.settlingRings(changes);
      if (!along) await wake();
    }, along);
    notify(back && { text, leave: back.leave, undo: async () => {
      await bringRingsBack(async rings => {
        const undone = await back.undo(rings);
        if (undone !== 'undone') notify({ text: keptText[undone] });
        return undone === 'undone';
      });
    } });
    return !!back;
  };
  return {
    /** `current`: the record as the editor opened it; `saved` when it already existed. */
    save: closing(async (entry: Entry, current: Entry, saved: boolean) => {
      const alarm = entry.kind === 'alarm';
      const rings = (item: Entry) => willRing(item, eventAlarms(item)[0]);
      const told = (text: string) => rings(entry) ? changedNotice(text, [[{ entry, alarm: eventAlarms(entry)[0] }]]) : text;
      const switchedOn = alarm && !rings(current) && rings(entry);
      const bringRingsBack = await alarmActions.editingRings([{ before: current, after: entry }], (wake, along) => write(async () => {
        await records.save(entry, current, along);
        await wake();
      }), { whole: true });
      // An edit can go back, as a deleted alarm can: the record returns as it was saved before.
      if (saved) notify({ text: alarm ? told(`Despertador alterado${switchedOn ? ' e ligado' : ''}`) : 'Compromisso alterado', undo: async () => {
        let callGone = false;
        await bringRingsBack(async rings => {
          if (alarm) await write(() => records.save(current, entry, rings));
          else callGone = await records.undoEdit(current, entry, rings);
        });
        if (callGone) notify({ text: 'Desfeito. Só a videochamada não volta.' });
      } });
      else if (alarm) notify({ text: told('Alarme salvo'), undo: () => write(() => db.deleteEntry(entry.id)) });
    }),
    /** `current`: the record that is open, the series or an occurrence of it. For `inPlace` and `movedFrom`, see the editor. */
    changeSeries: closing(async (action: RecurringAction, current: Entry, inPlace?: Partial<Entry>, movedFrom?: string) => {
      if (!inPlace) {
        const undoable = await withNotice(action.edited ? 'Compromisso alterado' : 'Compromisso excluído', (settle, along) => records.editSeries(action, settle, movedFrom, along), action);
        if (!undoable && !action.edited) notify({ text: 'Excluído também no Google Agenda. Isso não volta.' });
        return;
      }
      const { status: _status, occurrenceStatuses: _statuses, ...ofSeries } = inPlace;
      const series = action.scope === 'all' ? await db.loadSeries(action.series.id) : [current];
      const bringRingsBack = await alarmActions.editingRings(series.map(before => ({ before, after: { ...before, ...(before.id === current.id ? inPlace : ofSeries) } })),
        (wake, along) => write(async () => { await db.changeRecurringEvent(action, along); await wake(); }), { whole: true });
      const changed = new Map((await db.loadSeries(action.series.id)).map(entry => [entry.id, entry]));
      notify({ text: 'Compromisso alterado', undo: async () => {
        await bringRingsBack(rings => write(() => db.undoEntries(series.flatMap(before => changed.has(before.id) ? [{ before, after: changed.get(before.id) }] : []), rings)));
      } });
    }),
    /** A series dragged to another time or day, or only its end; `done`: what to say of it. */
    moveSeries: (action: RecurringAction, done = 'Compromisso movido') => withNotice(done, (settle, along) => records.editSeries(action, settle, undefined, along), action),
    remove: closing(async (entry: Entry, notifyGuests?: boolean, decoration?: RemovedDecoration) => {
      if (entry.kind === 'alarm') { await alarmActions.remove([{ entry, alarm: eventAlarms(entry)[0] }]); return; }
      await records.remove(entry, notifyGuests, decoration);
      // The "Desfazer" of a change to it, still on screen, would have nothing to undo.
      notify(decoration && { text: `Decoração excluída. O valor ${decoration.counted ? 'continua no' : 'saiu do'} faturamento.` });
    }),
    /** Sends to Google what is only in the Life; `series` when it is a change to a whole series. */
    publish: closing(async (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean, series?: RecurringAction) => {
      if (series) await withNotice('Compromisso alterado', (settle, along) => records.publishSeries(series, { addMeet, sendInvites, inviteEmail, quiet }, settle, along), series);
      else await records.publish(entry, addMeet, sendInvites, inviteEmail, quiet);
    }),
    moveCalendar: closing(records.moveCalendar),
    cancelPublish: closing(records.cancelPublish),
  };
}
export type RecordEdits = ReturnType<typeof recordEdits>;
