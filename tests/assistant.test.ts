import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { chatTools, prepareToolAction, previewTool } from '../src/chatgpt/event-tool';

const context = { id: 'app-generated', calendarId: 'selected-locally', zone: 'America/Sao_Paulo' };
const args = { title: 'Dentista', startDay: '2027-05-03', endDay: '2027-05-03', startTime: '09:30', endTime: '10:15', allDay: false, location: null, description: 'Levar exames' };

describe('ferramentas de agenda e despertador', () => {
  const at = DateTime.fromISO('2027-05-01T10:00:00', { zone: context.zone });

  it('prepara uma série semanal no ambiente Android que não fornece navigator.userAgent', async () => {
    const weekly = {
      title: 'Compromisso semanal de teste', startDay: '2026-12-11', endDay: null,
      startTime: '10:30', endTime: '11:30', durationMinutes: null, allDay: false,
      calendar: null, location: null, description: null, guests: null, meeting: null,
      frequency: 'weekly', interval: 1, weekdays: [5], until: null, attendance: null, includeInTimeline: null,
      status: null, busy: null, visibility: null, color: null, notificationOffsets: null, wake: null, alarmOffset: null,
    };
    const androidNow = DateTime.fromISO('2026-12-09T18:50', { zone: context.zone });
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    vi.stubGlobal('process', { env: {} });
    let prepared: Awaited<ReturnType<typeof previewTool>>;
    try {
      prepared = await previewTool('create_event', weekly, context.id, androidNow);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(prepared.trace.output).toMatchObject({ ok: true });
    expect(prepared.action).toMatchObject({ state: 'pending', entry: {
      startDay: '2026-12-11', endDay: '2026-12-11', startTime: '10:30', endTime: '11:30', frequency: 'weekly', weekdays: [5],
    } });
  });

  it('oferece consultas, lotes e as edições de ocorrência, com objetos estritos em todos os níveis', () => {
    const tools = chatTools.map(t => t.function);
    expect(tools.every(t => t.strict)).toBe(true);
    expect(tools.map(t => t.name)).toEqual([
      'list_calendars', 'search', 'free_time', 'create_events', 'create_alarms', 'update_events', 'update_alarms', 'delete_records',
      'edit_event', 'delete_event',
    ]);
    const strict = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(strict);
      if (!node || typeof node !== 'object') return;
      const value = node as { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
      if (value.properties) {
        expect(value.additionalProperties).toBe(false);
        expect(value.required).toEqual(Object.keys(value.properties));
      }
      Object.values(node).forEach(strict);
    };
    for (const t of tools) strict(t.parameters);
  });

  it('pede campos básicos ausentes e preenche os padrões do compromisso', async () => {
    await expect(prepareToolAction('create_event', { title: 'Dentista' }, context.id, at)).rejects.toMatchObject({
      missing: ['data do compromisso', 'horário inicial'],
    });
    const proposal = await prepareToolAction('create_event', { title: 'Dentista', startDay: '2027-05-03', startTime: '23:30' }, context.id, at);
    expect(proposal.entry).toMatchObject({ title: 'Dentista', zone: context.zone, startTime: '23:30', endDay: '2027-05-04', endTime: '00:30',
      mode: 'silent', alarmOffset: 30, alarmNoticeOffset: 120, status: 'pending', guests: '',
      includeInTimeline: false, frequency: 'none', allDay: false, offsets: [] });
    const whole = await prepareToolAction('create_event', { title: 'Feriado', startDay: '2027-05-03', allDay: true }, context.id, at);
    expect(whole.entry).toMatchObject({ startDay: '2027-05-03', endDay: '2027-05-03', allDay: true });
  });

  it('rejeita IDs inventados, parâmetros extras, datas inválidas e DST inexistente', async () => {
    await expect(prepareToolAction('delete_event', { targetTitle: 'Dentista', id: 'injected' }, context.id, at)).rejects.toThrow();
    await expect(prepareToolAction('create_event', { ...args, endTime: '09:00' }, context.id, at)).rejects.toThrow(/término/);
    await expect(prepareToolAction('create_event', { ...args, startDay: '2027-03-14', endDay: '2027-03-14', startTime: '02:30', endTime: '04:00' },
      context.id, at.setZone('America/New_York'))).rejects.toThrow(/horário/);
  });

  it('propõe o próximo dia escolhido para um alarme e aplica seus padrões', async () => {
    await expect(prepareToolAction('create_alarm', { title: 'Acordar' }, 'alarm', at)).rejects.toMatchObject({ missing: ['horário inicial'] });
    const result = await prepareToolAction('create_alarm', { startTime: '07:00', weekdays: [1, 3] }, 'alarm', at);
    expect(result.entry).toMatchObject({ id: 'alarm', kind: 'alarm', title: 'Despertador', startDay: '2027-05-03', startTime: '07:00',
      weekdays: [1, 3], sound: 'default', ringMinutes: 5, snooze: 10, vibrate: true, alarmNoticeOffset: 120 });
  });
});
