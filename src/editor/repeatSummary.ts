import { DateTime } from 'luxon';
import { type Entry, type Frequency, partDays } from '../model';

/** What a repetition says: as the Life keeps it in a commitment, also the one read from a Google series. */
export type RepeatValues = Pick<Entry, 'frequency' | 'interval' | 'weekdays' | 'until' | 'count' | 'monthlyWeek'>;
export type RepeatEnd = 'never' | 'date' | 'count';
export type Custom = RepeatValues & { ends: RepeatEnd };
export const simpleRepeat = (frequency: Frequency, change: Partial<RepeatValues> = {}): RepeatValues =>
  ({ frequency, interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined, ...change });

/** Where "Personalizar…" starts: the rule in use, with every weekday it has, also when it came from Google. */
export function customStart(rule: RepeatValues | undefined, weekday: number): Custom {
  if (!rule || rule.frequency === 'none') return { ...simpleRepeat('weekly', { weekdays: [weekday] }), ends: 'never' };
  return { ...rule, weekdays: rule.frequency === 'weekly' && !rule.weekdays.length ? [weekday] : rule.weekdays, ends: rule.count ? 'count' : rule.until ? 'date' : 'never' };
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

/** The whole repetition, as the field shows it: the rule and, if it has one, its end. */
export function repeatSummary(values: RepeatValues, startDay: string) {
  const rule = repeatRuleText(values, startDay);
  if (values.frequency === 'none') return rule;
  if (values.count) return `${rule}, ${values.count === 1 ? '1 vez' : `${values.count} vezes`}`;
  return values.until ? `${rule}, até ${DateTime.fromISO(values.until).toFormat('dd/MM/yyyy')}` : rule;
}

const ruleFrequencies: Record<string, Frequency> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const ruleDays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/**
 * The repetition of an imported or Google series, read from its RRULE, when the Life can say it in the same words.
 * Anything it cannot (several rules, BYSETPOS, more than one day of the month…) gives undefined.
 */
export function scheduleRepeat(schedule: string | undefined): RepeatValues | undefined {
  const rules = schedule?.match(/^RRULE:.*$/gm) ?? [];
  if (rules.length !== 1) return;
  const parts = new Map(rules[0].slice(6).trim().split(';').map(part => part.split('=') as [string, string]));
  const frequency = ruleFrequencies[parts.get('FREQ') ?? ''];
  const known = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL', 'WKST', 'BYMONTHDAY', 'BYMONTH']);
  if (!frequency || [...parts.keys()].some(key => !known.has(key))) return;
  const interval = Number(parts.get('INTERVAL') ?? 1);
  const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : undefined;
  const untilText = parts.get('UNTIL');
  // A timed UNTIL is in UTC: in Brazil the last day can be the day before the one it writes.
  const until = !untilText ? '' : untilText.endsWith('Z') ? DateTime.fromISO(untilText, { zone: 'utc' }).toLocal().toISODate() ?? ''
    : `${untilText.slice(0, 4)}-${untilText.slice(4, 6)}-${untilText.slice(6, 8)}`;
  const byDay = parts.get('BYDAY')?.split(',') ?? [];
  let weekdays: number[] = [];
  let monthlyWeek: number | undefined;
  if (frequency === 'weekly') {
    weekdays = byDay.map(day => ruleDays.indexOf(day) + 1);
    if (weekdays.some(day => day < 1)) return;
  } else if (frequency === 'monthly' && byDay.length) {
    const nth = /^(-?\d)([A-Z]{2})$/.exec(byDay[0]);
    if (byDay.length !== 1 || !nth || parts.has('BYMONTHDAY')) return;
    monthlyWeek = Number(nth[1]);
  } else if (byDay.length) return;
  if ((parts.get('BYMONTHDAY') ?? '').includes(',') || !Number.isInteger(interval) || interval < 1) return;
  return { frequency, interval, weekdays, until, count, monthlyWeek };
}

/** The repetition of an imported or Google series, up to where this part of it goes: a divided one ends there before Google says so. */
export function seriesRepeat(series: Entry): RepeatValues | undefined {
  const rule = scheduleRepeat(series.icalSchedule);
  const { last } = partDays(series);
  return rule && last && (!rule.until || last < rule.until) ? { ...rule, count: undefined, until: last } : rule;
}
