import { strToU8, zipSync } from 'fflate';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { parseCalendarFile } from '../core/model/calendarImport';
import { occurrences } from '../core/model';
import { alertJobs } from './support/alerts';

const calendar = (events: string, name = 'Google de teste') => strToU8(`BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:${name}
X-WR-TIMEZONE:America/New_York
${events}
END:VCALENDAR`);
const events = `BEGIN:VEVENT
UID:serie
SUMMARY:Aula semanal
DTSTART;TZID=America/New_York:20260301T090000
DTEND;TZID=America/New_York:20260301T100000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=America/New_York:20260308T090000
BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-PT20M
END:VALARM
END:VEVENT
BEGIN:VEVENT
UID:serie
RECURRENCE-ID:20260315T130000Z
DTSTART;TZID=America/New_York:20260316T110000
DTEND;TZID=America/New_York:20260316T120000
SUMMARY:Aula reagendada
END:VEVENT
BEGIN:VEVENT
UID:ferias
SUMMARY:Férias
DTSTART;VALUE=DATE:20260306
DTEND;VALUE=DATE:20260308
END:VEVENT`;

const from = DateTime.fromISO('2026-03-01', { zone: 'UTC' });
const to = from.plus({ months: 1 });

describe('importação do Google Agenda', () => {
  it('abre o ZIP e o ICS avulso com as mesmas identidades por agenda e evento', () => {
    const bytes = calendar(events);
    const [one] = parseCalendarFile('conta.ics', bytes);
    const [same, other] = parseCalendarFile('contas.zip', zipSync({ 'conta.ics': bytes, 'outra.ics': calendar('', 'Outra agenda') }));
    expect(same.calendar.id).toBe(one.calendar.id);
    expect(same.groups.flat().map(e => e.id)).toEqual(one.groups.flat().map(e => e.id));
    expect(other.calendar.id).not.toBe(one.calendar.id);
    expect(other.calendar.name).toBe('Outra agenda');
    expect(other.groups).toEqual([]);
  });

  it('preserva dias inteiros, horário de verão, exclusões e uma ocorrência reagendada', () => {
    const [imported] = parseCalendarFile('conta.ics', calendar(events));
    const entries = imported.groups.flat();
    const weekly = entries.find(entry => entry.title === 'Aula semanal')!;
    const moved = entries.find(entry => entry.title === 'Aula reagendada')!;
    const vacation = entries.find(entry => entry.title === 'Férias')!;
    expect(moved.icalParentId).toBe(weekly.id);
    expect(occurrences(weekly, from, to).map(o => o.start.toUTC().toISO())).toEqual([
      '2026-03-01T14:00:00.000Z', '2026-03-22T13:00:00.000Z',
    ]);
    expect(occurrences(moved, from, to)[0].start.toUTC().toISO()).toBe('2026-03-16T15:00:00.000Z');
    const [allDay] = occurrences(vacation, from.setZone('America/Sao_Paulo'), to);
    expect([allDay.start.toISODate(), allDay.end.toISODate()]).toEqual(['2026-03-06', '2026-03-08']);
    expect(alertJobs(entries, [imported.calendar], from)).toEqual([]);
  });

  it('recusa um ZIP sem calendários antes de qualquer gravação', () => {
    expect(() => parseCalendarFile('contas.zip', zipSync({ 'readme.txt': strToU8('teste') }))).toThrow('não contém arquivos .ics');
  });
});
