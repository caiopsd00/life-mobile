import { strToU8 } from 'fflate';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { duplicateEntry } from '../core/editor/duplicateEntry';
import { repeatSummary, simpleRepeat } from '../core/editor/repeatSummary';
import { parseCalendarFile } from '../core/model/calendarImport';
import { freshEntry, isFinished, legacyEntry, newEventAlarm, nextOccurrence, occurrences, occurrenceStatusKey, withCountedUntil, type Entry } from '../core/model';
import { settleEdit } from '../core/model/edits';
import { occurrenceDraft, planRecurringChange, shiftEntry, recurringOccurrence, type RecurringAction } from '../core/model/recurringEvents';
import { alertJobs } from './support/alerts';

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
  it('muda ou exclui "este evento até" o dia escolhido, inclusive o que já foi mudado à parte, e mantém o resto da série', () => {
    const series = diary({ until: '2027-01-06' });
    const fourth = recurringOccurrence(series, '2027-01-04')!;
    const kept = change(series, { scope: 'this', occurrence: fourth, edited: { ...occurrenceDraft(series, fourth), title: 'Já mudada' }, newId: 'kept' }).updates;
    const [master, apart] = [kept.find(entry => entry.id === 'series')!, kept.find(entry => entry.id === 'kept')!];
    const third = recurringOccurrence(master, '2027-01-03')!;
    const range = { series: master, original: master, occurrence: third, untilDay: '2027-01-05' };
    const edited = { ...occurrenceDraft(master, third), title: 'Viagem', startTime: '10:00', endTime: '11:30' };
    const { updates } = planRecurringChange({ ...range, scope: 'until', edited, newId: 'range' }, [apart]);
    expect(projection(updates)).toEqual([
      ['02 09:00', 'Rotina'], ['03 10:00', 'Viagem'], ['04 10:00', 'Viagem'], ['05 10:00', 'Viagem'], ['06 09:00', 'Rotina']]);
    expect(updates.find(entry => entry.id === 'kept')).toMatchObject({ endTime: '11:30' });
    const removed = planRecurringChange({ ...range, scope: 'until' }, [apart]);
    expect(removed.deletes).toEqual(['kept']);
    expect(projection(removed.updates)).toEqual([['02 09:00', 'Rotina'], ['06 09:00', 'Rotina']]);
    expect(() => planRecurringChange({ ...range, scope: 'until', untilDay: '2027-01-02' }, [])).toThrow(/igual ou depois/);
    // O status é só da ocorrência aberta, mesmo quando o resto vale até a data.
    const done = planRecurringChange({ ...range, scope: 'until', edited: { ...edited, occurrenceStatuses: { '2027-01-03': 'done' } }, newId: 'done' }, [apart]);
    expect(done.updates.filter(entry => entry.status === 'done').map(entry => entry.startDay)).toEqual(['2027-01-03']);
  });

  it('"este evento até" a partir de um dia adiado ou antecipado pega os que a agenda mostra dele em diante, e nenhum anterior', () => {
    const series = diary({ until: '2027-01-08' });
    const moved = (day: string, to: string, id: string, base = series) => {
      const occurrence = recurringOccurrence(base, day)!;
      return change(base, { scope: 'this', occurrence, edited: { ...occurrenceDraft(base, occurrence), title: id, startDay: to, endDay: to, startTime: '14:00', endTime: '15:00' }, newId: id }).updates;
    };
    const left = (master: Entry, original: Entry, children: Entry[], untilDay: string) => {
      const { updates, deletes } = planRecurringChange({ series: master, original, scope: 'until', untilDay }, children);
      return projection([updates.find(entry => entry.id === 'series') ?? master, ...children.filter(entry => !deletes.includes(entry.id))]).map(([when]) => when);
    };
    const [late, putOff] = moved('2027-01-03', '2027-01-06', 'adiado');
    expect(left(late, putOff, [putOff], '2027-01-07')).toEqual(['02 09:00', '04 09:00', '05 09:00', '06 09:00', '08 09:00']);
    expect(left(late, putOff, [putOff], '2027-01-06')).toEqual(['02 09:00', '04 09:00', '05 09:00', '06 09:00', '07 09:00', '08 09:00']);
    const [early, broughtForward] = moved('2027-01-07', '2027-01-04', 'antecipado');
    expect(left(early, broughtForward, [broughtForward], '2027-01-06')).toEqual(['02 09:00', '03 09:00', '04 09:00', '08 09:00']);
    // Aberto num dia da própria série, o que foi levado para antes dele também fica.
    const fifth = recurringOccurrence(early, '2027-01-05')!;
    expect(planRecurringChange({ series: early, original: early, occurrence: fifth, scope: 'until', untilDay: '2027-01-08' }, [broughtForward]).deletes).toEqual([]);
  });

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

  it('leva a ocorrência já mudada quando a série inteira troca de horário e de fuso', () => {
    const series = diary();
    const third = recurringOccurrence(series, '2027-01-03')!;
    const kept = change(series, { scope: 'this', occurrence: third, edited: { ...occurrenceDraft(series, third), title: 'Especial', startTime: '12:00', endTime: '13:00' }, newId: 'single' }).updates;
    const [master, exception] = kept;
    const { updates } = change(master, { scope: 'all', edited: { ...master, startTime: '10:00', endTime: '11:00', zone: 'America/Sao_Paulo' } }, [exception]);
    expect(projection(updates)).toEqual([['02 13:00', 'Rotina'], ['03 16:00', 'Especial'], ['04 13:00', 'Rotina'], ['05 13:00', 'Rotina']]);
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

  it('o status de um dia fica nele quando o compromisso passa a se repetir e quando a série toda muda a partir do dia mudado à parte', () => {
    const finished = (entries: Entry[]) => entries.flatMap(entry => occurrences(entry, at('2027-01-01'), at('2027-01-08')))
      .filter(isFinished).map(item => item.start.toFormat('dd HH:mm'));
    const single = diary({ frequency: 'none', startDay: '2027-01-02', endDay: '2027-01-02', status: 'done' });
    expect(finished([settleEdit(single, { ...single, frequency: 'daily' })])).toEqual([`02 ${single.startTime}`]);
    const series = diary();
    const occurrence = recurringOccurrence(series, '2027-01-03')!;
    const [master, apart] = change(series, { scope: 'this', occurrence, newId: 'apart', edited: { ...occurrenceDraft(series, occurrence), title: 'Outro' } }).updates;
    for (const scope of ['all', 'following'] as const) {
      const { updates, deletes } = planRecurringChange({ series: master, original: apart, scope, newId: scope === 'all' ? undefined : 'nova',
        edited: { ...occurrenceDraft(apart, undefined, master), location: 'Sala 2', status: 'done' } }, [apart]);
      expect([finished(updates), deletes]).toEqual([[`03 ${series.startTime}`], []]);
    }
    // Deixou de se repetir: o dia que fica guarda o status dele, também se mudou de horário junto.
    const marked = diary({ occurrenceStatuses: { '2027-01-03': 'done' } });
    for (const [day, shown] of [['2027-01-03', ['03 15:00']], ['2027-01-04', []]] as const) {
      const opened = recurringOccurrence(marked, day)!;
      const { updates } = change(marked, { scope: 'all', occurrence: opened, edited: { ...occurrenceDraft(marked, opened), startTime: '15:00', endTime: '16:00', frequency: 'none', until: '' } });
      expect([updates.length, finished(updates)]).toEqual([1, shown]);
    }
  });

  it('em outro horário, o toque dispensado volta a valer em cada registro que mudou de hora, e o desligado continua desligado', () => {
    const alarms = [{ ...newEventAlarm('a'), alarmSkipDay: '2027-01-03' }, { ...newEventAlarm('b'), alarmEnabled: false }];
    const series = diary({ alarms });
    const occurrence = recurringOccurrence(series, '2027-01-03')!;
    const opened = occurrenceDraft(series, occurrence);
    const later = { ...opened, startTime: '15:00', endTime: '16:00' };
    const state = (entries: Entry[]) => entries.map(entry => entry.alarms!.map(alarm => alarm.alarmEnabled === false ? 'desligado' : alarm.alarmSkipDay || 'toca').join());
    expect(state([settleEdit(opened, later)])).toEqual(['toca,desligado']);
    expect(state([settleEdit(opened, { ...opened, title: 'Outro' })])).toEqual(['2027-01-03,desligado']);
    // Só o dia que mudou de horário; a série guarda o dela.
    const single = change(series, { scope: 'this', occurrence, newId: 'apart', edited: later }).updates;
    expect(state(single)).toEqual(['2027-01-03,desligado', 'toca,desligado']);
    // A série toda, com o dia mudado à parte junto; outro nome não mexe em nenhum.
    const [master, apart] = change(series, { scope: 'this', occurrence, newId: 'apart', edited: { ...opened, title: 'Outro' } }).updates;
    const next = recurringOccurrence(master, '2027-01-04')!;
    const all = (fields: Partial<Entry>) => state(change(master, { scope: 'all', occurrence: next, edited: { ...occurrenceDraft(master, next), ...fields } }, [apart]).updates);
    expect(all({ startTime: '15:00', endTime: '16:00' })).toEqual(['toca,desligado', 'toca,desligado']);
    expect(all({ location: 'Sala 2' })).toEqual(['2027-01-03,desligado', '2027-01-03,desligado']);
  });
});

it('mantém a quantidade de vezes, os dias tirados e o que cada ocorrência mudou à parte, qualquer que seja a ocorrência aberta', () => {
  const series = withCountedUntil(diary({ frequency: 'weekly', weekdays: [6], count: 5, until: '', recurrenceRange: { excluded: [+at('2027-01-16T09:00')] } }));
  const apart: Entry = { ...diary({ frequency: 'none', until: '', offsets: [45] }), id: 'apart', icalParentId: 'series', recurrenceId: +at('2027-01-23T09:00'),
    startDay: '2027-01-23', endDay: '2027-01-23' };
  const master = { ...series, recurrenceRange: { excluded: [...series.recurrenceRange!.excluded!, apart.recurrenceId!] } };
  const second = recurringOccurrence(master, '2027-01-09')!;
  // O editor conta de novo o fim a partir da ocorrência aberta, e a proposta do chat volta do banco como objeto novo.
  const edit = (fields: Partial<Entry>) => JSON.parse(JSON.stringify(withCountedUntil({ ...occurrenceDraft(master, second), ...fields }))) as Entry;
  const shown = (scope: 'all' | 'following', fields: Partial<Entry>) =>
    projection(change(master, { scope, occurrence: second, edited: edit(fields), newId: 'next' }, [apart]).updates, '2027-01-01', '2027-03-01').map(([start]) => start);
  expect(shown('all', { title: 'Fisioterapia' })).toEqual(['02 09:00', '09 09:00', '23 09:00', '30 09:00']);
  expect(shown('all', { startDay: '2027-01-10', endDay: '2027-01-10' })).toEqual(['03 09:00', '10 09:00', '24 09:00', '31 09:00']);
  expect(shown('following', { startTime: '15:00', endTime: '16:00' })).toEqual(['02 09:00', '09 15:00', '23 15:00', '30 15:00']);
  // Com repetição nova, a quantidade vale desde o começo da série.
  expect(shown('all', { weekdays: [3, 6] })).toEqual(['02 09:00', '06 09:00', '09 09:00', '13 09:00', '16 09:00', '23 09:00']);
  expect(change(master, { scope: 'all', occurrence: second, edited: edit({ title: 'Fisioterapia' }) }, [apart]).updates.find(entry => entry.id === 'apart'))
    .toMatchObject({ title: 'Fisioterapia', offsets: [45] });
});

it('move um compromisso arrastado mantendo a duração, inclusive para outro dia', () => {
  const visit: Entry = { ...freshEntry('visit', 'local', '2035-03-01'), zone: 'America/Sao_Paulo', endDay: '2035-03-01', startTime: '22:30', endTime: '23:30' };
  expect(shiftEntry(visit, 45 * 60_000)).toMatchObject({ startDay: '2035-03-01', startTime: '23:15', endDay: '2035-03-02', endTime: '00:15' });
  expect(shiftEntry(visit, -2 * 86_400_000)).toMatchObject({ startDay: '2035-02-27', startTime: '22:30', endDay: '2035-02-27', endTime: '23:30' });
});

it('puxado só o fim, o começo fica, e a duração nunca passa de 15 minutos para baixo, mesmo se ele mudou no meio do caminho', () => {
  const visit: Entry = { ...freshEntry('visit', 'local', '2035-03-01'), zone: 'America/Sao_Paulo', endDay: '2035-03-01', startTime: '22:30', endTime: '23:30' };
  expect(shiftEntry(visit, { end: 30 * 60_000 })).toEqual({ ...visit, endDay: '2035-03-02', endTime: '00:00' });
  expect(shiftEntry(visit, { end: -90 * 60_000 })).toEqual({ ...visit, endTime: '22:45' });
});

it('uma série semanal movida de dia diz os novos dias no texto e na cópia, e o que saiu dela continua fora', () => {
  const days = (entry: Entry) => occurrences(entry, at('2027-01-01'), at('2027-02-01')).map(item => item.day.slice(-2)).join(' ');
  const shown = (entry: Entry) => [days(entry), days(duplicateEntry(entry, 'copia')), repeatSummary(entry, entry.startDay)];
  const move = (series: Entry, from: string, to: string, scope: 'all' | 'following' = 'all') => {
    const occurrence = recurringOccurrence(series, from)!;
    return change(series, { scope, occurrence, newId: 'next', edited: { ...occurrenceDraft(series, occurrence), startDay: to, endDay: to } }).updates.at(-1)!;
  };
  const series = diary({ frequency: 'weekly', weekdays: [3, 1], startDay: '2027-01-04', endDay: '2027-01-04', until: '2027-01-20',
    recurrenceRange: { excluded: [+at('2027-01-11T09:00')] } });
  const later = move(series, '2027-01-06', '2027-01-07');
  expect(shown(later)).toEqual(['05 07 14 19 21', '05 07 14 19 21', 'Toda semana: terça e quinta, até 21/01/2027']);
  expect(shown(move(later, '2027-01-07', '2027-01-03'))).toEqual(['01 03 10 15 17', '01 03 10 15 17', 'Toda semana: sexta e domingo, até 17/01/2027']);
  expect(shown(move(later, '2027-01-14', '2027-01-13', 'following'))).toEqual(['13 18 20', '13 18 20', 'Toda semana: segunda e quarta, até 20/01/2027']);
  // Movida antes de o Life guardar os dias de origem, ela dizia os antigos.
  const { weekdays: _own, ...dates } = later.recurrenceShift!.dates;
  expect(legacyEntry({ ...later, weekdays: [3, 1], recurrenceShift: { ...later.recurrenceShift!, dates } })).toEqual(later);
});

it('passa a série para o dia inteiro nos mesmos dias, mesmo a partir de uma ocorrência com outro horário', () => {
  // On March 14 New York skips from 2:00 to 3:00: that day the class ends an hour later on the clock.
  const series = diary({ zone: 'America/New_York', startDay: '2027-03-13', endDay: '2027-03-13', startTime: '00:30', endTime: '02:30', until: '2027-03-16' });
  const skipped = recurringOccurrence(series, '2027-03-14')!;
  const apart = { ...occurrenceDraft(series, skipped), id: 'apart', icalParentId: 'series', recurrenceId: '2027-03-14', startTime: '15:00', endTime: '16:00' };
  const whole = (original: Entry, occurrence?: typeof skipped) => planRecurringChange({ series, original, occurrence, scope: 'all',
    edited: { ...occurrenceDraft(original, occurrence, occurrence ? undefined : series), allDay: true } }, []).updates[0];
  for (const next of [whole(series, skipped), whole(apart)]) expect(next).toMatchObject({ allDay: true, startDay: '2027-03-13', endDay: '2027-03-13' });
});

it('a repetição nova numa parte da série dividida fica nos dias dessa parte, a não ser que ganhe outro fim', () => {
  const series = diary({ until: '' });
  const split = recurringOccurrence(series, '2027-01-06')!;
  const [first, second] = change(series, { scope: 'following', occurrence: split, newId: 'second', edited: { ...occurrenceDraft(series, split), title: 'Nova' } }).updates;
  // The same days, now said as a weekly repetition, an hour later.
  const weekly = (part: Entry, day: string, scope: 'all' | 'following', fields: Partial<Entry> = {}) => {
    const occurrence = recurringOccurrence(part, day)!;
    return change(part, { scope, occurrence, newId: 'third', edited: { ...occurrenceDraft(part, occurrence),
      frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '10:00', endTime: '11:00', ...fields } }).updates;
  };
  const days = (entries: Entry[]) => projection(entries).map(([start, title]) => `${start} ${title}`);
  const [rotina, nova] = [['02', '03', '04', '05'], ['06', '07', '08']];
  expect(days([first!, ...weekly(second!, '2027-01-07', 'all')])).toEqual([...rotina.map(day => `${day} 09:00 Rotina`), ...nova.map(day => `${day} 10:00 Nova`)]);
  expect(days([...weekly(first!, '2027-01-03', 'all'), second!])).toEqual([...rotina.map(day => `${day} 10:00 Rotina`), ...nova.map(day => `${day} 09:00 Nova`)]);
  expect(days([...weekly(first!, '2027-01-04', 'following'), second!]))
    .toEqual(['02 09:00 Rotina', '03 09:00 Rotina', '04 10:00 Rotina', '05 10:00 Rotina', ...nova.map(day => `${day} 09:00 Nova`)]);
  expect(weekly(first!, '2027-01-03', 'all', { until: '2027-01-07' })[0]).toMatchObject({ startDay: '2027-01-02', until: '2027-01-07', recurrenceRange: undefined });
});

it('troca a repetição mensal para o dia da semana da ocorrência aberta, e não para o do início da série', () => {
  // 12/01/2027 é terça; 12/02/2027, a ocorrência aberta, é a 2ª sexta do mês.
  const series = diary({ frequency: 'monthly', startDay: '2027-01-12', endDay: '2027-01-12', until: '' });
  const occurrence = recurringOccurrence(series, '2027-02-12')!;
  const edited = { ...occurrenceDraft(series, occurrence), monthlyWeek: 2 };
  const days = (entries: Entry[]) => entries.flatMap(entry => occurrences(entry, at('2027-01-01'), at('2027-05-01')).map(item => item.day)).sort();
  expect(days(change(series, { scope: 'following', occurrence, edited, newId: 'next' }).updates))
    .toEqual(['2027-01-12', '2027-02-12', '2027-03-12', '2027-04-09']);
  expect(days(change(series, { scope: 'all', occurrence, edited }).updates)).toEqual(['2027-02-12', '2027-03-12', '2027-04-09']);
});

it('a repetição escolhida num dia da série começa na primeira vez em que ela cai nele, e o dia mudado à parte só acompanha a hora', () => {
  // Todo dia desde sábado, 02/01/2027, aberta na quarta, 13/01.
  const series = diary({ until: '' });
  const draft = (entry: Entry, day: string) => ({ occurrence: recurringOccurrence(entry, day)!, edited: occurrenceDraft(entry, recurringOccurrence(entry, day)) });
  const cut = draft(series, '2027-01-08');
  const [, second] = change(series, { ...cut, scope: 'following', newId: 'second', edited: { ...cut.edited, title: 'Nova' } }).updates;
  const day = draft(series, '2027-01-15');
  const [master, apart] = change(series, { ...day, scope: 'this', newId: 'apart', edited: { ...day.edited, title: 'À parte', startTime: '15:00', endTime: '16:00' } }).updates;
  const chosen = (entry: Entry, rule: Partial<Entry>, scope: 'all' | 'following' = 'all', children: Entry[] = []) => {
    const opened = draft(entry, '2027-01-13');
    return projection(change(entry, { ...opened, scope, newId: 'next', edited: { ...opened.edited, ...rule } }, children).updates, '2027-01-01', '2027-02-01');
  };
  const days = (shown: string[][]) => shown.map(([start]) => start!.slice(0, 2)).join(' ');
  expect([series, second!].map(entry => days(chosen(entry, simpleRepeat('weekly'))))).toEqual(['06 13 20 27', '13 20 27']);
  expect((['monthly', 'yearly'] as const).map(frequency => days(chosen(series, simpleRepeat(frequency))))).toEqual(['13', '13']);
  for (const scope of ['all', 'following'] as const) {
    expect(chosen(master!, { ...simpleRepeat('weekly'), startTime: '10:00', endTime: '11:00' }, scope, [apart!]), scope).toContainEqual(['15 16:00', 'À parte']);
  }
});

it('mudar só o fim da série deixa fora o que saiu dela, e o editor diz onde termina a que foi encurtada', () => {
  const series = diary({ until: '', recurrenceRange: { excluded: [+at('2027-01-04T09:00'), +at('2027-01-05T09:00')] } });
  const apart: Entry = { ...diary({ frequency: 'none', until: '' }), id: 'apart', icalParentId: 'series', recurrenceId: +at('2027-01-05T09:00'), startDay: '2027-01-05', endDay: '2027-01-05',
    startTime: '15:00', endTime: '16:00' };
  const ends = (entry: Entry, fields: Partial<Entry>, scope: 'all' | 'following' = 'all') => {
    const occurrence = recurringOccurrence(entry, '2027-01-03')!;
    const { updates } = change(entry, { scope, occurrence, newId: 'next', edited: withCountedUntil({ ...occurrenceDraft(entry, occurrence), ...fields }) }, [apart]);
    return projection([...updates, ...updates.some(item => item.id === 'apart') ? [] : [apart]]).map(([start]) => start.replace(' 09:00', '')).join(' ');
  };
  for (const scope of ['all', 'following'] as const) expect(ends(series, { until: '2027-01-06' }, scope), scope).toBe('02 03 05 15:00 06');
  // Counted from the start of the series, or from the occurrence this part starts on.
  expect([ends(series, { count: 6 }), ends(series, { count: 4 }, 'following')]).toEqual(['02 03 05 15:00 06 07', '02 03 05 15:00 06']);
  expect(ends(series, { startDay: '2027-01-04', endDay: '2027-01-04', until: '2027-01-07' })).toBe('03 04 06 15:00 07');
  // Opened on a day moved on its own, from where the series has that day, and not from where it was taken to.
  const taken = { ...apart, startDay: '2027-01-07', endDay: '2027-01-07' };
  const counted = planRecurringChange({ series, original: taken, scope: 'following', newId: 'next', edited: withCountedUntil({ ...occurrenceDraft(taken, undefined, series), count: 4 }) }, [taken]);
  expect(projection(counted.updates, '2027-01-01', '2027-01-20').map(([start]) => start.slice(0, 2)).join(' ')).toBe('02 03 06 07 07 08');
  expect(() => ends(series, { until: '2027-01-01' })).toThrow('O fim da repetição ficou antes do início da série.');
  const [short] = change(series, { scope: 'following', occurrence: recurringOccurrence(series, '2027-01-07')! }).updates;
  expect(occurrenceDraft(short!, recurringOccurrence(short!, '2027-01-03')).until).toBe('2027-01-06');
  expect([ends(short!, { title: 'Outra' }), ends(short!, { until: '' }), ends(short!, { until: '2027-01-03' })]).toEqual(['02 03 05 15:00 06', '02 03 05 15:00 06 07 08', '02 03 05 15:00']);
});
