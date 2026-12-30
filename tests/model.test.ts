import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { effectiveMode, eventStatus, freshEntry, nextAlarmTime, occurrences, validateEntry, type Calendar, type Entry } from '../core/model';
import { alertJobs, planAlerts } from './support/alerts';

const at = (iso: string, zone = 'America/Sao_Paulo') => DateTime.fromISO(iso, { zone });
const calendar: Calendar = { id: 'calendar', name: 'Agenda de teste', color: '#60a5fa', mode: 'silent', visible: true };
const build = (data: Partial<Entry> = {}): Entry => ({ ...freshEntry('evt', calendar.id, '2027-01-04'), title: 'Reunião', startDay: '2027-01-04', endDay: '2027-01-04', startTime: '09:00', endTime: '10:00', zone: 'America/Sao_Paulo', ...data });

describe('agenda local', () => {
  it('usa as mesmas ocorrências nas duas visões e preserva a duração atravessando a meia-noite', () => {
    const e = build({ startTime: '23:00', endDay: '2027-01-05', endTime: '02:00' });
    const found = occurrences(e, at('2027-01-05'), at('2027-01-06'));
    expect(found.map(o => o.key)).toEqual(['evt:2027-01-04']);
    expect(found[0].end.diff(found[0].start, 'hours').hours).toBe(3);
  });
  it('mantém dias inteiros como datas civis mesmo vendo de outro fuso', () => {
    const from = at('2027-01-04', 'Pacific/Auckland');
    const [event] = occurrences(build({ allDay: true, endDay: '2027-01-05' }), from, from.plus({ days: 3 }));
    expect(event.start.toISODate()).toBe('2027-01-04');
    expect(event.end.toISODate()).toBe('2027-01-06');
  });
  it('repete em dias da semana, pula uma data e respeita o limite', () => {
    const e = build({ frequency: 'weekly', weekdays: [1, 3], until: '2027-01-11', skipDay: '2027-01-06' });
    expect(occurrences(e, at('2027-01-04'), at('2027-01-20')).map(o => o.day)).toEqual(['2027-01-04', '2027-01-11']);
  });
  it('preserva a hora civil em mudança de horário de verão', () => {
    const e = build({ startDay: '2027-03-12', endDay: '2027-03-12', zone: 'America/New_York', frequency: 'daily' });
    const found = occurrences(e, at('2027-03-12', e.zone), at('2027-03-16', e.zone));
    expect(found.map(o => o.start.hour)).toEqual([9, 9, 9, 9]);
    expect(found.map(o => o.start.offset)).toEqual([-300, -300, -240, -240]);
  });
  it('não move uma recorrência do dia 31 para dias de um mês mais curto', () => {
    const e = build({ startDay: '2027-01-31', endDay: '2027-01-31', frequency: 'monthly' });
    expect(occurrences(e, at('2027-01-31'), at('2027-04-01')).map(o => o.day)).toEqual(['2027-01-31', '2027-03-31']);
  });
  it('valida título, datas reais, fuso, horário e término', () => {
    expect(validateEntry(build())).toBeUndefined();
    expect(validateEntry(build({ title: ' ' }))).toMatch(/título/);
    expect(validateEntry(build({ startDay: '2027-02-30' }))).toMatch(/data/);
    expect(validateEntry(build({ zone: 'fake/zone' }))).toMatch(/fuso/);
    expect(validateEntry(build({ startTime: '27:00' }))).toMatch(/horário/);
    expect(validateEntry(build({ endTime: '08:59' }))).toMatch(/término/);
  });
});

describe('projeção de alertas do Android', () => {
  const now = at('2027-01-04T07:00');
  it('herda o modo da agenda e respeita a substituição para evento silencioso', () => {
    const c = { ...calendar, mode: 'alarm' as const };
    expect(effectiveMode(build(), c)).toBe('alarm');
    expect(alertJobs([build({ mode: 'silent' })], [c], now)).toEqual([]);
  });
  it('agenda múltiplos lembretes sem duplicar, mesmo ocultando a agenda', () => {
    const c = { ...calendar, visible: false, mode: 'notification' as const };
    expect(alertJobs([build({ offsets: [10, 10, 0] })], [c], now).map(j => DateTime.fromMillis(j.at).setZone('America/Sao_Paulo').toFormat('HH:mm'))).toEqual(['08:50', '09:00']);
  });
  it('carrega a conta e o intervalo de cada ocorrência em vez do horário de disparo', () => {
    const c = { ...calendar, mode: 'notification' as const, googlePrimaryAccount: 'conta@example.com' };
    const daily = build({ frequency: 'daily', startTime: '16:00', endTime: '17:10', offsets: [240] });
    const [first, second] = alertJobs([daily], [c], now);
    expect(first.at).toBe(+at('2027-01-04T12:00'));
    expect(first.reminder).toMatchObject({ calendar: 'conta@example.com',
      start: +at('2027-01-04T16:00'), end: +at('2027-01-04T17:10') });
    expect(second.reminder).toMatchObject({ start: +at('2027-01-05T16:00'), end: +at('2027-01-05T17:10') });
  });

  it('leva as datas civis inclusivas de um lembrete de dia inteiro', () => {
    const c = { ...calendar, name: 'Projetos', mode: 'notification' as const };
    const [notice] = alertJobs([build({ allDay: true, endDay: '2027-01-06', alarmTime: '09:00' })], [c], now);
    expect(notice.reminder).toMatchObject({ calendar: 'Projetos',
      allDay: { first: '2027-01-04', last: '2027-01-06' } });
  });

  it('usa o horário explícito em um evento de dia inteiro', () => {
    const [a] = alertJobs([build({ allDay: true, mode: 'alarm', alarmTime: '18:00', offsets: [30] })], [calendar], now);
    expect(a.at).toBe(+at('2027-01-04T17:30'));
  });
  it('não agenda alerta vencido, tarefa concluída ou despertador desligado', () => {
    expect(alertJobs([build({ mode: 'alarm', offsets: [180], kind: 'event' }), build({ kind: 'task', mode: 'alarm', completed: ['2027-01-04'] }), build({ kind: 'alarm', mode: 'alarm', enabled: false })], [calendar], now)).toEqual([]);
  });
  it('não descarta compromissos pontuais distantes', () => {
    expect(alertJobs([build({ startDay: '2030-01-01', endDay: '2030-01-01', mode: 'notification' })], [calendar], now)).toHaveLength(1);
  });
});

it('programa uma série anual antiga além da janela de seis meses', () => {
  const now = DateTime.fromISO('2027-01-01T00:00', { zone: 'America/Sao_Paulo' });
  const yearly = build({ startDay: '2025-09-01', endDay: '2025-09-01', frequency: 'yearly',
    mode: 'alarm', alarmOffset: 30, alarmNoticeOffset: 120, offsets: [3 * 24 * 60], notifyWithAlarm: true });
  const jobTime = DateTime.fromISO('2027-09-01T08:30', { zone: yearly.zone });
  expect(nextAlarmTime(yearly, now)).toBe(+jobTime);
  expect(alertJobs([yearly], [calendar], now).slice(0, 3).map(job => job.at)).toEqual([
    +jobTime.plus({ minutes: 30 }).minus({ days: 3 }), +jobTime.minus({ hours: 2 }), +jobTime,
  ]);
});

it('mantém uma reserva e calcula a renovação antes de esgotar os disparos', () => {
  const now = DateTime.fromISO('2027-01-04T00:00', { zone: 'America/Sao_Paulo' });
  const daily = build({ frequency: 'daily', mode: 'alarm', alarmOffset: 0 });
  const initial = planAlerts([daily], [calendar], now);
  expect(initial.jobs).toHaveLength(32);
  const later = DateTime.fromMillis(initial.replenishAt! + 1, { zone: daily.zone });
  const renewed = planAlerts([daily], [calendar], later);
  expect(renewed.jobs[0].id).toBe(initial.jobs[24].id);
  expect(renewed.jobs[31].at).toBeGreaterThan(initial.jobs[31].at);
});

it('limita lembretes da agenda às próximas semanas e renova antes do fim', () => {
  const now = at('2027-01-04T00:00');
  const horizon = +now + 35 * 86_400_000;
  const weekly = build({ frequency: 'weekly', weekdays: [1, 3], mode: 'notification', offsets: [10] });
  const plan = planAlerts([weekly], [calendar], now);
  expect(plan.jobs.length).toBe(10);
  expect(plan.jobs.every(job => job.at <= horizon && job.mode === 'notification')).toBe(true);
  expect(plan.replenishAt).toBeLessThanOrEqual(+now + 35 * 86_400_000 * 3 / 4);
  const renewed = planAlerts([weekly], [calendar], DateTime.fromMillis(plan.replenishAt! + 1, { zone: now.zone }));
  expect(renewed.jobs.at(-1)!.at).toBeGreaterThan(plan.jobs.at(-1)!.at);

  // A yearly reminder keeps only its next firing, however far away.
  const yearly = build({ startDay: '2020-09-01', endDay: '2020-09-01', frequency: 'yearly', mode: 'notification', offsets: [0] });
  const birthday = planAlerts([yearly], [calendar], now);
  expect(birthday.jobs.map(job => DateTime.fromMillis(job.at, { zone: now.zone }).toISODate())).toEqual(['2027-09-01']);

  // Alarms keep the full reserve.
  expect(planAlerts([build({ frequency: 'daily', mode: 'alarm', alarmOffset: 0 })], [calendar], now).jobs).toHaveLength(32);
});

it('a reserva do domo se dá por finalizada na hora da saída, sem gravar nada e sem passar por cima do que o usuário escolheu', () => {
  vi.useFakeTimers();
  try {
    const stay = { ...freshEntry('r', 'domo', '2026-12-28'), title: 'Bia Lua (Airbnb)', description: 'Telefone: \nCódigo Airbnb: HMTESTE', startTime: '14:00', endDay: '2026-12-30', endTime: '11:00', zone: 'America/Sao_Paulo' };
    const at = (time: string, entry: Entry = stay) => { vi.setSystemTime(new Date(`2026-12-30T${time}:00-03:00`)); return eventStatus(entry); };
    expect([at('10:59'), at('11:00')]).toEqual(['pending', 'done']);
    expect(stay.status).toBeUndefined();
    expect(at('12:00', { ...stay, status: 'inProgress' })).toBe('inProgress');
    // Written by hand, he says in the name where it came from; the decoration and any other commitment stay as they are.
    expect(['Bia fora', 'Viagem'].map(title => at('12:00', { ...stay, title, description: '' }))).toEqual(['done', 'pending']);
    expect(at('12:00', { ...stay, title: 'Decoração', description: 'Decoração do Código Airbnb: HMTESTE' })).toBe('pending');
    expect(at('12:00', { ...stay, title: 'Jantar fora', description: '', startDay: '2026-12-29', endDay: '2026-12-29' })).toBe('pending');
  } finally { vi.useRealTimers(); }
});
