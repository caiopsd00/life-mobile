import { eventAlarmState, withoutEventAlarm } from '../alarms/alarmEdits';
import type { Calendar, Entry } from '../model';
import { writeTransaction } from './connection';
import { deleteEntryRow, parseEntry } from './entryRows';
import { writeEntry } from './entryWrites';

type RemovedAlarm = { entry: Entry; remaining?: NonNullable<ReturnType<typeof withoutEventAlarm>> };

export function removeAlarmCard(id: string, alarmId: string): Promise<RemovedAlarm> {
  return writeTransaction(async db => {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
    if (!row) throw new Error('O despertador já foi removido.');
    const entry = parseEntry(row.body);
    if (entry.kind === 'alarm') {
      await deleteEntryRow(db, id);
      return { entry };
    }
    const calendar = entry.calendarId === null ? null
      : await db.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', entry.calendarId);
    const remaining = withoutEventAlarm(entry, alarmId, calendar ? JSON.parse(calendar.body) as Calendar : undefined);
    if (!remaining) throw new Error('O despertador já foi removido.');
    await writeEntry(db, { ...entry, ...remaining });
    return { entry, remaining };
  });
}

export function restoreAlarmCard({ entry, remaining }: RemovedAlarm) {
  return writeTransaction(async db => {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', entry.id);
    if (!remaining) {
      if (row) throw new Error('O despertador já existe.');
      await writeEntry(db, entry);
      return;
    }
    if (!row) throw new Error('O compromisso já foi removido.');
    const current = parseEntry(row.body);
    const comparable = { ...eventAlarmState(current), alarms: current.alarms ?? eventAlarmState(current).alarms };
    if (JSON.stringify(comparable) !== JSON.stringify(remaining)) throw new Error('Os alertas do compromisso foram alterados.');
    await writeEntry(db, { ...current, ...eventAlarmState(entry) });
  });
}
