import { DateTime } from 'luxon';
import { alarmActions, type AlarmNotice } from '../../core/alarms/alarmActions';
import { waitLabel } from '../../core/alarms/alarmLabels';
import { quickAlarm } from '../../core/alarms/quickAlarm';
import { device } from '../../core/device';
import { type AlarmDefaults, type Entry, nextAlarmFiring } from '../../core/model';
import { shiftEntry } from '../../core/model/recurringEvents';
import { recordActions } from '../../core/records/recordActions';
import { recordEdits } from '../../core/records/recordEdits';
import { deleteEntry } from '../../core/storage';
import type { MoveEvent } from '../agenda/useMoveFlow';

type Work = Parameters<typeof recordActions>[0] & Omit<Parameters<typeof alarmActions>[0], 'write' | 'calendars'> & Pick<Parameters<typeof recordEdits>[0], 'leaving'>;

/** What the screens do to the commitments and the alarms, each with its notice and its "Desfazer". */
export function workspaceActions({ notify, queueChanged, leaving, ...work }: Work) {
  const { write, calendars } = work;
  const records = recordActions(work);
  const alarms = alarmActions({ write, calendars, notify, queueChanged });
  const edits = recordEdits({ write, records, alarmActions: alarms, notify, leaving });
  /** A commitment dragged to another time or day, or only its end, with "Desfazer". */
  const move: MoveEvent = async (item, shift, scope, tellGuests, sure) => {
    const done = typeof shift === 'number' ? 'Compromisso movido' : 'Duração alterada';
    if (scope) {
      const days = await records.moveTime(item, shift, scope, tellGuests, sure, action => edits.moveSeries(action, done));
      return typeof days === 'number' ? days : undefined;
    }
    let moved: Awaited<ReturnType<typeof records.moveTime>>;
    // Only its time changes, never the alarms: none of them has to be woken.
    const bringRingsBack = await alarms.editingRings([{ before: item.entry, after: shiftEntry(item.entry, shift) }],
      async (_wake, along) => { moved = await records.moveTime(item, shift, undefined, tellGuests, false, undefined, along); }, { whole: true });
    notify({ text: done, undo: () => bringRingsBack(async rings => {
      if (typeof moved === 'object') await records.undoEdit(moved.before, moved.edited, rings);
    }) });
  };
  /** An adjustment of the Air Domo's list, with its way back. */
  const adjust = async (entry: Entry, original: Entry) => {
    const bringRingsBack = await alarms.editingRings([{ before: original, after: entry }], (wake, along) => write(async () => {
      await records.save(entry, original, along);
      await wake();
    }), { whole: true });
    return () => bringRingsBack(async rings => { await records.undoEdit(original, entry, rings); });
  };
  return { records, alarms, edits, move, adjust };
}
export type WorkspaceActions = ReturnType<typeof workspaceActions>;

/** An alarm that starts with the time alone. `saveAndArm`: it is saved and the plan of alerts already has it. `gone`: it was undone. */
export async function saveQuickAlarm(time: string, defaults: AlarmDefaults, { saveAndArm, write, notify, gone }: {
  saveAndArm: (entry: Entry) => Promise<void>; write: (job: () => Promise<unknown>) => Promise<void>; notify: (notice: AlarmNotice) => void; gone: (entry: Entry) => void;
}) {
  const entry = quickAlarm(device.newId(), time, defaults);
  await saveAndArm(entry);
  const now = DateTime.local();
  const next = nextAlarmFiring(entry, now);
  notify({ text: next ? `Alarme salvo · Próximo disparo ${waitLabel(Math.ceil((next.at - +now) / 60_000))}` : 'Alarme salvo', undo: async () => {
    await write(() => deleteEntry(entry.id));
    gone(entry);
  } });
  return entry;
}
