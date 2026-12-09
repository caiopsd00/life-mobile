import { strToU8 } from 'fflate';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { parseCalendarFile } from '../src/calendarImport';
import { alertJobs, freshEntry, nextOccurrence, occurrences, occurrenceStatusKey, type Entry } from '../src/model';
import { occurrenceDraft, planRecurringChange, recurringOccurrence, type RecurringAction } from '../src/recurringEvents';

const at = (date: string) => DateTime.fromISO(date, { zone: 'UTC' });
const projection = (entries: Entry[], from = '2027-01-01', to = '2027-01-09') =>
  entries.flatMap(entry => occurrences(entry, at(from), at(to)).map(item =>
    [item.start.toUTC().toFormat('dd HH:mm'), item.entry.title])).sort((a, b) => a[0].localeCompare(b[0]));

const diary = (overrides: Partial<Entry> = {}): Entry => ({
  ...freshEntry('series', null, '2027-01-02'), title: 'Rotina', zone: 'UTC', endDay: '2027-01-02',
  startTime: '09:00', endTime: '10:00', frequency: 'daily', until: '2027-01-05', ...overrides,
});

const change = (series: Entry, fields: Omit<RecurringAction, 'series' | 'original'>, children: Entry[] = []) =>
  planRecurringChange({ series, original: series, ...fields }, children);

describe('escopo de edição de eventos recorrentes', () => {
  it('move e renomeia só a ocorrência escolhida e também move seu alerta', () => {
    const series = diary({ mode: 'notification', offsets: [15] });
    const occurrence = recurringOccurrence(series, '2027-01-03')!;
    const edited = { ...occurrenceDraft(series, occurrence), title: 'Especial', startTime: '12:00', endTime: '13:00' };
    const { updates } = change(series, { scope: 'this', occurrence, edited, newId: 'single' });
    expect(projection(updates)).toEqual([['02 09:00', 'Rotina'], ['03 12:00', 'Especial'], ['04 09:00', 'Rotina'], ['05 09:00', 'Rotina']]);
    expect(alertJobs(updates, [], at('2027-01-01')).map(job => at(new Date(job.at).toISOString()).toFormat('dd HH:mm')))
      .toEqual(['02 08:45', '03 11:45', '04 08:45', '05 08:45']);
    const [master, exception] = updates;
    expect(exception.icalParentId).toBe(master.id);
    const deleted = planRecurringChange({ series: master, original: exception, scope: 'this' }, [exception]);
    expect(deleted).toEqual({ updates: [], deletes: ['single'] });
    expect(projection([master])).toEqual([['02 09:00', 'Rotina'], ['04 09:00', 'Rotina'], ['05 09:00', 'Rotina']]);
  });

  it('divide uma série sem repetir o passado ou reancorar o intervalo', () => {
    const series = diary({ frequency: 'weekly', interval: 2, weekdays: [1, 4], startDay: '2027-01-04', endDay: '2027-01-04', until: '2027-01-24' });
    const occurrence = recurringOccurrence(series, '2027-01-07')!;
    const { updates } = change(series, { scope: 'following', occurrence, newId: 'future',
      edited: { ...occurrenceDraft(series, occurrence), title: 'Nova rotina' } });
    expect(projection(updates, '2027-01-01', '2027-02-01')).toEqual([
      ['04 09:00', 'Rotina'], ['07 09:00', 'Nova rotina'], ['18 09:00', 'Nova rotina'], ['21 09:00', 'Nova rotina'],
    ]);
  });

  it('aplica mudanças em todos os eventos usando o horário aberto como referência', () => {
    const series = diary();
    const occurrence = recurringOccurrence(series, '2027-01-04')!;
    const { updates } = change(series, { scope: 'all', occurrence, edited: {
      ...occurrenceDraft(series, occurrence), title: 'Mais tarde', startTime: '11:00', endTime: '12:00',
    } });
    expect(projection(updates)).toEqual([['02 11:00', 'Mais tarde'], ['03 11:00', 'Mais tarde'], ['04 11:00', 'Mais tarde'], ['05 11:00', 'Mais tarde']]);
    expect(change(series, { scope: 'all' }, [{ ...series, id: 'exception' }]).deletes).toEqual(['series', 'exception']);
  });

  it('exclui desta ocorrência em diante preservando o trecho de uma ocorrência anterior que passa da data de corte', () => {
    const series = diary({ endDay: '2027-01-03' });
    const occurrence = recurringOccurrence(series, '2027-01-03')!;
    const { updates: [past] } = change(series, { scope: 'following', occurrence });
    expect(occurrences(past, at('2027-01-03T09:30'), at('2027-01-04')).map(item => item.day)).toEqual(['2027-01-02']);
    expect(nextOccurrence(past, at('2027-01-03T10:00'))).toBeUndefined();
  });

  it('preserva COUNT, BYDAY, RDATE e EXDATE importados enquanto muda os horários do trecho futuro', () => {
    const [imported] = parseCalendarFile('agenda.ics', strToU8(`BEGIN:VCALENDAR
VERSION:2.0
X-WR-TIMEZONE:UTC
BEGIN:VEVENT
UID:rotina
DTSTART:20270104T090000Z
DTEND:20270104T100000Z
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4
RDATE:20270118T140000Z
EXDATE:20270111T090000Z
SUMMARY:Importado
END:VEVENT
BEGIN:VEVENT
UID:rotina
RECURRENCE-ID:20270125T090000Z
DTSTART:20270128T090000Z
DTEND:20270128T100000Z
SUMMARY:Mudado antes
END:VEVENT
END:VCALENDAR`));
    const [[series, moved]] = imported.groups;
    const occurrence = recurringOccurrence(series, '2027-01-18', String(+at('2027-01-18T09:00')))!;
    const reference = occurrenceDraft(series, occurrence);
    const { updates } = change(series, { scope: 'following', occurrence, newId: 'future',
      edited: { ...reference, startDay: '2027-01-19', endDay: '2027-01-19' } }, [moved]);
    expect(projection(updates, '2027-01-01', '2027-03-01')).toEqual([
      ['04 09:00', 'Importado'], ['19 09:00', 'Importado'], ['19 14:00', 'Importado'], ['29 09:00', 'Mudado antes'],
    ]);
    expect(updates[2].icalParentId).toBe('future');
    expect(updates[2].recurrenceId).toBe(+at('2027-01-25T09:00'));
    const cut = recurringOccurrence(updates[1], '2027-01-19', String(+at('2027-01-19T14:00')))!;
    const trimmed = change(updates[1], { scope: 'following', occurrence: cut }, [updates[2]]);
    expect(trimmed.deletes).toEqual([moved.id]);
    expect(projection(trimmed.updates, '2027-01-01', '2027-03-01')).toEqual([['19 09:00', 'Importado']]);
  });

  it('persiste o status da ocorrência editada ao mudar seu horário', () => {
    const series = diary({ occurrenceStatuses: { '2027-01-03': 'done' } });
    const occurrence = recurringOccurrence(series, '2027-01-03')!;
    const { updates: [edited] } = change(series, { scope: 'all', occurrence,
      edited: { ...occurrenceDraft(series, occurrence), startDay: '2027-01-04', endDay: '2027-01-04' } });
    const moved = recurringOccurrence(edited, '2027-01-04')!;
    expect(edited.occurrenceStatuses?.[occurrenceStatusKey(moved)!]).toBe('done');
  });
});
