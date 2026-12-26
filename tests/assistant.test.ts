import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { makeAction } from '../core/assistant/actions';
import { chatTools, previewTool } from '../core/assistant/eventTool';

const context = { id: 'app-generated', calendarId: 'selected-locally', zone: 'America/Sao_Paulo' };
const args = { title: 'Dentista', startDay: '2027-05-03', endDay: '2027-05-03', startTime: '09:30', endTime: '10:15', allDay: false, location: null, description: 'Levar exames' };

describe('ferramentas de agenda e despertador', () => {
  const at = DateTime.fromISO('2027-05-01T10:00:00', { zone: context.zone });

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

  it('pede campos básicos ausentes e preenche os padrões do compromisso', () => {
    expect(() => makeAction('event', 'create', { title: 'Dentista' }, context.id, at)).toThrow(expect.objectContaining({
      missing: ['data do compromisso', 'horário inicial'],
    }));
    const proposal = makeAction('event', 'create', { title: 'Dentista', startDay: '2027-05-03', startTime: '23:30' }, context.id, at);
    expect(proposal.entry).toMatchObject({ title: 'Dentista', zone: context.zone, startTime: '23:30', endDay: '2027-05-04', endTime: '00:30',
      mode: 'silent', alarmOffset: 30, alarmNoticeOffset: 120, status: 'pending', guests: '',
      includeInTimeline: false, frequency: 'none', allDay: false, offsets: [] });
    const whole = makeAction('event', 'create', { title: 'Feriado', startDay: '2027-05-03', allDay: true }, context.id, at);
    expect(whole.entry).toMatchObject({ startDay: '2027-05-03', endDay: '2027-05-03', allDay: true });
  });

  it('rejeita IDs inventados, parâmetros extras, datas inválidas e DST inexistente', () => {
    const injected = previewTool('delete_event', { targetTitle: 'Dentista', id: 'injected' }, context.id, at);
    expect(injected).toMatchObject({ trace: { output: { ok: false, code: 'INVALID_INPUT' } } });
    expect(injected.action).toBeUndefined();
    expect(previewTool('delete_event', { targetTitle: 'Dentista' }, context.id, at)).toMatchObject({
      action: { state: 'pending', operation: 'delete', selector: { targetTitle: 'Dentista' } } });
    expect(() => makeAction('event', 'create', { ...args, endTime: '09:00' }, context.id, at)).toThrow(/término/);
    expect(() => makeAction('event', 'create', { ...args, startDay: '2027-03-14', endDay: '2027-03-14', startTime: '02:30', endTime: '04:00' },
      context.id, at.setZone('America/New_York'))).toThrow(/horário/);
  });

  it('propõe o próximo dia escolhido para um alarme e aplica seus padrões', () => {
    expect(() => makeAction('alarm', 'create', { title: 'Acordar' }, 'alarm', at)).toThrow(expect.objectContaining({ missing: ['horário inicial'] }));
    const result = makeAction('alarm', 'create', { startTime: '07:00', weekdays: [1, 3] }, 'alarm', at);
    expect(result.entry).toMatchObject({ id: 'alarm', kind: 'alarm', title: 'Despertador', startDay: '2027-05-03', startTime: '07:00',
      weekdays: [1, 3], sound: 'default', ringMinutes: 5, snooze: 10, vibrate: true, alarmNoticeOffset: 120 });
  });
});
