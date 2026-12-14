import { DateTime } from 'luxon';
import { frequencies, weekdayLabels, type Entry } from './model';

const sameDays = (days: number[], expected: number[]) => days.length === expected.length && days.every((day, i) => day === expected[i]);

/** A short, natural description of how an alarm repeats. */
const weekdayNames = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

export function repeatLabel(entry: Entry) {
  if (entry.icalSeries) return 'Série recorrente';
  const rule = repeatRule(entry);
  return entry.count && entry.frequency !== 'none' ? `${rule} · ${entry.count === 1 ? '1 vez' : `${entry.count} vezes`}` : rule;
}

/** "Na 2ª terça" or "Na última sexta", from the start date of a monthly repetition by weekday. */
export function monthlyWeekLabel(startDay: string, week: number) {
  const day = DateTime.fromISO(startDay);
  const name = weekdayNames[day.weekday - 1];
  // Sábado and domingo are masculine: "No 2º sábado", "No último domingo".
  const masculine = day.weekday >= 6;
  if (week < 0) return `${masculine ? 'No último' : 'Na última'} ${name}`;
  return `${masculine ? 'No' : 'Na'} ${week}${masculine ? 'º' : 'ª'} ${name}`;
}

function repeatRule(entry: Entry) {
  const every = Math.max(1, entry.interval || 1);
  switch (entry.frequency) {
    case 'daily': return every === 1 ? 'Todos os dias' : `A cada ${every} dias`;
    case 'weekly': {
      const days = [...new Set(entry.weekdays)].filter(day => day >= 1 && day <= 7).sort((a, b) => a - b);
      const which = !days.length ? 'Toda semana' : sameDays(days, [1, 2, 3, 4, 5, 6, 7]) ? 'Todos os dias'
        : sameDays(days, [1, 2, 3, 4, 5]) ? 'Dias úteis' : sameDays(days, [6, 7]) ? 'Fins de semana'
        : days.map(day => weekdayLabels[day - 1]).join(', ');
      return every === 1 ? which : `A cada ${every} semanas · ${which}`;
    }
    case 'monthly': {
      const which = entry.monthlyWeek ? ` · ${monthlyWeekLabel(entry.startDay, entry.monthlyWeek).toLowerCase()}` : '';
      return (every === 1 ? frequencies.monthly : `A cada ${every} meses`) + which;
    }
    case 'yearly': return every === 1 ? frequencies.yearly : `A cada ${every} anos`;
    default: return entry.kind === 'alarm' ? 'Uma vez' : frequencies.none;
  }
}

export function waitLabel(minutes: number) {
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `em ${minutes} min`;
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `em ${hours} h ${rest} min` : `em ${hours} h`;
  }
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? 'em 1 dia' : `em ${days} dias`;
}

/** "Hoje, 07:00 · em 8 h 12 min", "Amanhã, 07:00 · em 1 dia" or "sex. 12/12, 07:00 · em 2 dias". */
export function nextRingLabel(next: DateTime, now: DateTime) {
  const local = next.setZone(now.zone).setLocale('pt-BR');
  const days = Math.round(local.startOf('day').diff(now.startOf('day'), 'days').days);
  const day = days === 0 ? 'Hoje' : days === 1 ? 'Amanhã' : local.toFormat(days < 7 ? 'ccc' : 'ccc dd/MM');
  const minutes = Math.ceil((+next - +now) / 60_000);
  return `${day}, ${local.toFormat('HH:mm')} · ${waitLabel(minutes)}`;
}
