import type { DateTime } from 'luxon';
import { frequencies, weekdayLabels, type Entry } from './model';

const sameDays = (days: number[], expected: number[]) => days.length === expected.length && days.every((day, i) => day === expected[i]);

/** A short, natural description of how an alarm repeats. */
export function repeatLabel(entry: Entry) {
  if (entry.icalSeries) return 'Série recorrente';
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
    case 'monthly': return every === 1 ? frequencies.monthly : `A cada ${every} meses`;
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
