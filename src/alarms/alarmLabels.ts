import { DateTime } from 'luxon';
import type { AlarmRef } from './alarmSeries';
import { dayKey, frequencies, nextAlarmFiring, rampChoices, weekdayLabels, type AlarmPause, type Entry } from '../model';

export const weekdayNames = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo'];

const sameDays = (days: number[], expected: number[]) => days.length === expected.length && days.every((day, i) => day === expected[i]);

/** A short, natural description of how an alarm repeats. */
export function repeatLabel(entry: Entry) {
  if (entry.icalSeries) return 'Série recorrente';
  const rule = repeatRule(entry);
  return entry.count && entry.frequency !== 'none' ? `${rule} · ${entry.count === 1 ? '1 vez' : `${entry.count} vezes`}` : rule;
}

/** "Na 2ª terça" or "Na última sexta", from the start date of a monthly repetition by weekday. */
export function monthlyWeekLabel(startDay: string, week: number) {
  const day = DateTime.fromISO(startDay);
  const name = weekdayNames[day.weekday - 1].replace('-feira', '');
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

/** "Hoje, 07:00", "Amanhã, 07:00" or "sex. 12/12, 07:00". */
export function ringMoment(next: DateTime, now: DateTime) {
  const local = next.setZone(now.zone).setLocale('pt-BR');
  const days = Math.round(local.startOf('day').diff(now.startOf('day'), 'days').days);
  const day = days === 0 ? 'Hoje' : days === 1 ? 'Amanhã' : local.toFormat(days < 7 ? 'ccc' : 'ccc dd/MM');
  return `${day}, ${local.toFormat('HH:mm')}`;
}

/** "Hoje, 07:00 · em 8 h 12 min". */
export const nextRingLabel = (next: DateTime, now: DateTime) => `${ringMoment(next, now)} · ${waitLabel(Math.ceil((+next - +now) / 60_000))}`;

/** "Amanhã, 07:00 · desligado": an alarm that is off, with when it would ring, if it still can. */
export const offLabel = (at: number | undefined, now: DateTime) =>
  at === undefined ? 'Desligado' : `${ringMoment(DateTime.fromMillis(at), now)} · desligado`;

/** "Hoje", "Amanhã", "Sexta-feira" within the week, or "sex., 12/12". */
export function relativeDay(at: DateTime, now: DateTime) {
  const days = Math.round(at.startOf('day').diff(now.startOf('day'), 'days').days);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Amanhã';
  const local = at.setLocale('pt-BR');
  return days > 1 && days < 7 ? local.toFormat('cccc').replace(/^./, c => c.toUpperCase()) : local.toFormat('ccc, dd/MM');
}

/** The short notice shown after switching an alarm on: when it rings next, counted from now. */
export function activationNotice(alarms: AlarmRef[], now: DateTime = DateTime.local()) {
  const next = Math.min(...alarms.map(({ entry, alarm }) => nextAlarmFiring(entry, now, alarm)?.at ?? Infinity));
  return next < Infinity ? `Despertador ativado · toca ${waitLabel(Math.ceil((next - +now) / 60_000))}` : 'Despertador ativado';
}

/** "1 d 2 h 30 min" */
export function alarmDuration(minutes: number) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const remainder = minutes % 60;
  return [days ? `${days} d` : '', hours ? `${hours} h` : '', remainder || !minutes ? `${remainder} min` : ''].filter(Boolean).join(' ');
}

export function rampLabel(seconds: number) {
  if (!seconds) return 'Desligado';
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
}
export const rampOptions = rampChoices.map(seconds => ({ id: String(seconds), label: seconds ? `De 0 ao volume do alarme em ${rampLabel(seconds)}` : 'Desligado · começa no volume do alarme' }));

/** What the pause of an alarm says in its settings. */
export function alarmPauseSummary(pause: AlarmPause | undefined, zone: string, now = DateTime.local()) {
  const local = now.setZone(zone);
  const today = dayKey(local.isValid ? local : now);
  const shortDate = (day: string) => DateTime.fromISO(day).toFormat('dd/MM/yyyy');
  if (!pause) return 'Sem pausa';
  const { startDay, endDay } = pause;
  if (endDay && endDay < today) return 'Sem pausa';
  const duration = (from: string, to: string) => {
    const count = Math.round(DateTime.fromISO(to, { zone: 'UTC' }).diff(DateTime.fromISO(from, { zone: 'UTC' }), 'days').days) + 1;
    return count === 1 ? '1 dia' : `${count} dias`;
  };
  if (startDay && startDay > today) {
    return endDay ? `Pausa de ${shortDate(startDay)} a ${shortDate(endDay)} · ${duration(startDay, endDay)}` : `Pausa a partir de ${shortDate(startDay)}`;
  }
  if (!endDay) return 'Pausado sem data de fim';
  return endDay === today ? 'Pausado até o fim de hoje' : `Pausado até ${shortDate(endDay)} · ${duration(today, endDay)}`;
}
