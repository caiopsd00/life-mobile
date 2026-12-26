import { Settings } from 'luxon';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customStart, readyRepeats, repeatSummary, seriesLimit, seriesRepeat } from '../core/editor/repeatSummary';
import { type RepeatValues, scheduleRepeat } from '../core/model/icalSchedule';
import { freshEntry } from '../core/model';

let previousZone: typeof Settings.defaultZone;
beforeAll(() => { previousZone = Settings.defaultZone; Settings.defaultZone = 'America/Sao_Paulo'; });
afterAll(() => { Settings.defaultZone = previousZone; });

const rule = (change: Partial<RepeatValues>): RepeatValues => ({ frequency: 'weekly', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined, ...change });
// 18/12/2026 é uma sexta-feira, a 3ª do mês.
const start = '2026-12-18';

it('diz a repetição inteira em palavras, com o fim quando há', () => {
  expect([
    rule({ frequency: 'none' }), rule({ frequency: 'daily' }), rule({ frequency: 'daily', interval: 3 }),
    rule({}), rule({ weekdays: [1, 2, 3, 4, 5] }), rule({ interval: 2, weekdays: [3, 1] }), rule({ weekdays: [6, 7], count: 4 }),
    rule({ frequency: 'monthly' }), rule({ frequency: 'monthly', monthlyWeek: 3, interval: 2 }), rule({ frequency: 'monthly', monthlyWeek: -1 }),
    rule({ frequency: 'yearly', until: '2030-12-18' }),
  ].map(values => repeatSummary(values, start))).toEqual([
    'Não se repete', 'Todos os dias', 'A cada 3 dias',
    'Toda semana: sexta', 'Todo dia útil (segunda a sexta)', 'A cada 2 semanas: segunda e quarta', 'Toda semana: sábado e domingo, 4 vezes',
    'Todo mês no dia 18', 'A cada 2 meses na 3ª sexta', 'Todo mês na última sexta',
    'Todo ano em 18 de dezembro, até 18/12/2030',
  ]);
  expect(repeatSummary(rule({ frequency: 'monthly', monthlyWeek: 2 }), '2026-12-12')).toBe('Todo mês no 2º sábado');
});

it('lê a regra de uma série do Google, e não inventa quando ela foge do que o Life sabe dizer', () => {
  const schedule = (line: string) => `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261218T120000\n${line}\nEND:VEVENT\nEND:VCALENDAR`;
  expect(repeatSummary(scheduleRepeat(schedule('RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=MO,TU,WE,TH,FR'))!, start)).toBe('Todo dia útil (segunda a sexta)');
  expect(repeatSummary(scheduleRepeat(schedule('RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=WE,FR;UNTIL=20280531'))!, start)).toBe('A cada 2 semanas: quarta e sexta, até 31/05/2028');
  expect(repeatSummary(scheduleRepeat(schedule('RRULE:FREQ=MONTHLY;BYDAY=3FR;COUNT=6'))!, start)).toBe('Todo mês na 3ª sexta, 6 vezes');
  expect(scheduleRepeat(schedule('RRULE:FREQ=DAILY;UNTIL=20270105T025959Z'))?.until).toBe('2027-01-04');
  expect(scheduleRepeat(schedule('RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1'))).toBeUndefined();
  expect(scheduleRepeat(schedule('RDATE:20261220T120000'))).toBeUndefined();
});

it('personalizar uma série do Google começa com todos os dias dela, não só com o da data', () => {
  // Fio dental às quartas e domingos, aberto num domingo.
  const flossing = scheduleRepeat('BEGIN:VCALENDAR\nBEGIN:VEVENT\nRRULE:FREQ=WEEKLY;BYDAY=WE,SU\nEND:VEVENT\nEND:VCALENDAR');
  expect(customStart(flossing, 7)).toMatchObject({ frequency: 'weekly', ends: 'never' });
  expect([...customStart(flossing, 7).weekdays].sort()).toEqual([3, 7]);
  expect(customStart(rule({ until: '2027-01-31' }), 5)).toMatchObject({ weekdays: [5], ends: 'date' });
  expect(customStart(undefined, 7)).toMatchObject({ weekdays: [7], ends: 'never' });
  // Divided before Google knows, this part of it ends on the day before the other one.
  const daily = { ...freshEntry('serie', 'agenda', '2027-01-04'), zone: 'America/Sao_Paulo', icalSeries: true, recurrenceRange: { before: Date.UTC(2027, 0, 10, 12) },
    icalSchedule: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nRRULE:FREQ=DAILY;COUNT=20\nEND:VEVENT\nEND:VCALENDAR' };
  expect(seriesRepeat(daily)).toMatchObject({ frequency: 'daily', count: undefined, until: '2027-01-09' });
});

it('a lista pronta mantém o fim que o compromisso tem, também numa regra do Google que o Life não sabe dizer', () => {
  const texts = (limit: Parameters<typeof readyRepeats>[1]) => readyRepeats(start, limit).slice(0, 3).map(({ values }) => repeatSummary(values, start));
  expect(texts({ until: '2027-01-31' })).toEqual(['Não se repete', 'Todos os dias, até 31/01/2027', 'Toda semana: sexta, até 31/01/2027']);
  expect(texts({ until: '2027-01-31', count: 7 })).toEqual(['Não se repete', 'Todos os dias, 7 vezes', 'Toda semana: sexta, 7 vezes']);
  const odd = { ...freshEntry('serie', 'agenda', start), icalSeries: true, icalSchedule: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1;UNTIL=20270201T025959Z\nEND:VEVENT\nEND:VCALENDAR' };
  expect(seriesLimit(odd).until).toBe('2027-01-31');
  expect(seriesLimit({ ...odd, icalSchedule: odd.icalSchedule.replace('UNTIL=20270201T025959Z', 'COUNT=9') })).toEqual({ until: '', count: 9 });
  expect(customStart(undefined, 5, seriesLimit(odd))).toMatchObject({ weekdays: [5], until: '2027-01-31', ends: 'date' });
});
