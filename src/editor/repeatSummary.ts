import { DateTime } from 'luxon';
import { type Entry, type Frequency, monthlyWeekOptions, partDays } from '../model';
import { type RepeatValues, scheduleLimit, scheduleRepeat } from '../model/icalSchedule';

/** Where a repetition ends, in the words of its fields. */
export type RepeatLimit = Pick<RepeatValues, 'until' | 'count'>;
export type RepeatEnd = 'never' | 'date' | 'count';
export type Custom = RepeatValues & { ends: RepeatEnd };
export const simpleRepeat = (frequency: Frequency, change: Partial<RepeatValues> = {}): RepeatValues =>
  ({ frequency, interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined, ...change });

/** The usual repetitions for a start date, as Google Agenda lists them. The end the commitment has stays in each: only "Personalizar…" takes it out. */
export function readyRepeats(startDay: string, { until, count }: RepeatLimit): { id: string; values: RepeatValues }[] {
  const end: RepeatLimit = count ? { until: '', count } : { until, count: undefined };
  return [
    { id: 'none', values: simpleRepeat('none') },
    { id: 'daily', values: simpleRepeat('daily', end) },
    { id: 'weekly', values: simpleRepeat('weekly', end) },
    { id: 'workdays', values: simpleRepeat('weekly', { weekdays: [1, 2, 3, 4, 5], ...end }) },
    { id: 'monthly', values: simpleRepeat('monthly', end) },
    ...monthlyWeekOptions(startDay).slice(0, 1).map(week => ({ id: 'monthlyWeek', values: simpleRepeat('monthly', { monthlyWeek: week, ...end }) })),
    { id: 'yearly', values: simpleRepeat('yearly', end) },
  ];
}

/** Where "Personalizar…" starts: the rule in use, with every weekday it has, also when it came from Google, and the end the commitment has. */
export function customStart(rule: RepeatValues | undefined, weekday: number, limit: RepeatLimit = rule ?? { until: '' }): Custom {
  const ends = limit.count ? 'count' : limit.until ? 'date' : 'never';
  if (!rule || rule.frequency === 'none') return { ...simpleRepeat('weekly', { weekdays: [weekday], until: limit.until, count: limit.count }), ends };
  return { ...rule, weekdays: rule.frequency === 'weekly' && !rule.weekdays.length ? [weekday] : rule.weekdays, ends };
}

const dayNames = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} e ${items.at(-1)}`;
const sameDays = (days: number[], expected: number[]) => days.length === expected.length && days.every((day, i) => day === expected[i]);

/** The weekday of the nth week of the month, with its article: "na 3ª sexta", "no último sábado". */
export function monthlyWeekWords(startDay: string, week: number) {
  const weekday = DateTime.fromISO(startDay).weekday;
  const masculine = weekday >= 6;
  const name = dayNames[weekday - 1];
  if (week < 0) return `${masculine ? 'no último' : 'na última'} ${name}`;
  return `${masculine ? 'no' : 'na'} ${week}${masculine ? 'º' : 'ª'} ${name}`;
}

/** The rule alone, without the end: "Toda semana: segunda e quarta", "A cada 2 meses no dia 15". */
export function repeatRuleText({ frequency, interval, weekdays, monthlyWeek }: RepeatValues, startDay: string) {
  const every = Math.max(1, interval || 1);
  const start = DateTime.fromISO(startDay).setLocale('pt-BR');
  switch (frequency) {
    case 'daily': return every === 1 ? 'Todos os dias' : `A cada ${every} dias`;
    case 'weekly': {
      const chosen = [...new Set(weekdays)].filter(day => day >= 1 && day <= 7).sort((a, b) => a - b);
      const days = chosen.length ? chosen : [start.weekday];
      if (every === 1 && sameDays(days, [1, 2, 3, 4, 5, 6, 7])) return 'Todos os dias';
      if (every === 1 && sameDays(days, [1, 2, 3, 4, 5])) return 'Todo dia útil (segunda a sexta)';
      const which = sameDays(days, [6, 7]) ? 'sábado e domingo' : list(days.map(day => dayNames[day - 1]));
      return `${every === 1 ? 'Toda semana' : `A cada ${every} semanas`}: ${which}`;
    }
    case 'monthly': {
      const when = monthlyWeek ? monthlyWeekWords(startDay, monthlyWeek) : `no dia ${start.day}`;
      return `${every === 1 ? 'Todo mês' : `A cada ${every} meses`} ${when}`;
    }
    case 'yearly': return `${every === 1 ? 'Todo ano' : `A cada ${every} anos`} em ${start.toFormat("d 'de' MMMM")}`;
    default: return 'Não se repete';
  }
}

/** The end of a repetition in words, if it has one: "10 vezes", "até 31/03/2027". */
export function repeatLimitText({ until, count }: RepeatLimit) {
  if (count) return count === 1 ? '1 vez' : `${count} vezes`;
  return until && `até ${DateTime.fromISO(until).toFormat('dd/MM/yyyy')}`;
}

/** The whole repetition, as the field shows it: the rule and, if it has one, its end. */
export const repeatSummary = (values: RepeatValues, startDay: string) =>
  [repeatRuleText(values, startDay), values.frequency !== 'none' && repeatLimitText(values)].filter(Boolean).join(', ');

/** The repetition of an imported or Google series, up to where this part of it goes: a divided one ends there before Google says so. */
export function seriesRepeat(series: Entry): RepeatValues | undefined {
  const rule = scheduleRepeat(series.icalSchedule);
  const { last } = partDays(series);
  return rule && last && (!rule.until || last < rule.until) ? { ...rule, count: undefined, until: last } : rule;
}

/** Where a series that came with its own rule ends, also when the Life cannot say the rest of it. */
export function seriesLimit(series: Entry): RepeatLimit {
  const { last } = partDays(series);
  const limit = scheduleLimit(series.icalSchedule);
  return seriesRepeat(series) ?? (last && (!limit.until || last < limit.until) ? { until: last, count: undefined } : limit);
}
