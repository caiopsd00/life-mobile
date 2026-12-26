import type { RemovedDecoration } from '../airDomo/panelApi';
import type { AlarmActions, AlarmNotice } from '../alarms/alarmActions';
import { willRing } from '../alarms/alarmEdits';
import { restoreSavedAlarms } from '../alarms/alarms';
import { type Entry, eventAlarms } from '../model';
import type { RecurringAction } from '../model/recurringEvents';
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
  const withNotice = async (text: string, make: (settle: (changes: db.RecordChange[]) => Promise<void>) => Promise<SeriesUndo | undefined>, action: RecurringAction) => {
    let bringRingsBack = async () => {};
    const back = await make(async changes => {
      bringRingsBack = await alarmActions.settlingRings(changes);
      await restoreSavedAlarms(action.original, action.edited, [action.original.id, action.series.id]);
    });
    notify(back && { text, leave: back.leave, undo: async () => {
      const undone = await back.undo();
      if (undone === 'undone') await bringRingsBack();
      else notify({ text: keptText[undone] });
    } });
    return !!back;
  };
  return {
    /** `current`: the record as the editor opened it; `saved` when it already existed. */
    save: closing(async (entry: Entry, current: Entry, saved: boolean) => {
      const alarm = entry.kind === 'alarm';
      const rings = (item: Entry) => willRing(item, eventAlarms(item)[0]);
      const switchedOn = alarm && !rings(current) && rings(entry);
      const bringRingsBack = await alarmActions.editingRings([{ before: current, after: entry }], wake => write(async () => {
        await records.save(entry, current);
        await wake();
      }));
      // An edit can go back, as a deleted alarm can: the record returns as it was saved before.
      if (saved) notify({ text: alarm ? `Despertador alterado${switchedOn ? ' e ligado' : ''}` : 'Compromisso alterado', undo: async () => {
        const callGone = !alarm && await records.undoEdit(current, entry);
        if (alarm) await write(() => records.save(current, entry));
        await bringRingsBack();
        if (callGone) notify({ text: 'Desfeito. Só a videochamada não volta.' });
      } });
      else if (alarm) notify({ text: 'Alarme salvo', undo: () => write(() => db.deleteEntry(entry.id)) });
    }),
    /** `current`: the record that is open, the series or an occurrence of it. For `inPlace` and `movedFrom`, see the editor. */
    changeSeries: closing(async (action: RecurringAction, current: Entry, inPlace?: Partial<Entry>, movedFrom?: string) => {
      if (!inPlace) {
        const undoable = await withNotice(action.edited ? 'Compromisso alterado' : 'Compromisso excluído', settle => records.editSeries(action, settle, movedFrom), action);
        if (!undoable && !action.edited) notify({ text: 'Excluído também no Google Agenda. Isso não volta.' });
        return;
      }
      const { status: _status, occurrenceStatuses: _statuses, ...ofSeries } = inPlace;
      const series = action.scope === 'all' ? await db.loadSeries(action.series.id) : [current];
      const bringRingsBack = await alarmActions.editingRings(series.map(before => ({ before, after: { ...before, ...(before.id === current.id ? inPlace : ofSeries) } })),
        wake => write(async () => { await db.changeRecurringEvent(action); await wake(); }));
      const changed = new Map((await db.loadSeries(action.series.id)).map(entry => [entry.id, entry]));
      notify({ text: 'Compromisso alterado', undo: async () => {
        await write(() => db.undoEntries(series.flatMap(before => changed.has(before.id) ? [{ before, after: changed.get(before.id) }] : [])));
        await bringRingsBack();
      } });
    }),
    /** A series dragged to another time or day. */
    moveSeries: (action: RecurringAction) => withNotice('Compromisso movido', settle => records.editSeries(action, settle), action),
    remove: closing(async (entry: Entry, notifyGuests?: boolean, decoration?: RemovedDecoration) => {
      if (entry.kind === 'alarm') { await alarmActions.remove([{ entry, alarm: eventAlarms(entry)[0] }]); return; }
      await records.remove(entry, notifyGuests, decoration);
      if (decoration) notify({ text: `Decoração excluída. O valor ${decoration.counted ? 'continua no' : 'saiu do'} faturamento.` });
    }),
    /** Sends to Google what is only in the Life; `series` when it is a change to a whole series. */
    publish: closing(async (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean, series?: RecurringAction) => {
      if (series) await withNotice('Compromisso alterado', settle => records.publishSeries(series, { addMeet, sendInvites, inviteEmail, quiet }, settle), series);
      else await records.publish(entry, addMeet, sendInvites, inviteEmail, quiet);
    }),
    moveCalendar: closing(records.moveCalendar),
    cancelPublish: closing(records.cancelPublish),
  };
}
export type RecordEdits = ReturnType<typeof recordEdits>;
