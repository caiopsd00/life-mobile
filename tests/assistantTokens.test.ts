import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import {
  answerChat, compactConversation, contextTokens, splitForCompaction, systemPrompt, type AgendaTools, type Respond,
} from '../src/assistant/chat';
import { compactionTriggerTokens, contextText, type AssistantMessage, type Message, type UserMessage } from '../src/assistant/history';
import { reduceToolOutput } from '../src/assistant/toolOutput';
import { prepareBatch } from '../src/assistant/batch';
import { creationDefaults } from '../src/settings/creationDefaults';
import type { Calendar } from '../src/model';
import { calling, reply as answer } from './support/steps';

const now = DateTime.fromISO('2027-01-04T16:20:00', { zone: 'America/Sao_Paulo' });
const encode = vi.fn(async () => ({ type: 'image_url' as const, image_url: { url: 'data:image/jpeg;base64,AA', detail: 'high' as const } }));
const user = (text: string): UserMessage => ({ role: 'user', text, attachments: [] });
const reply = (text: string): AssistantMessage => ({ role: 'assistant', text, status: 'complete' });
const calendar = { id: 'pessoal', name: 'Pessoal', color: '#cae211', visible: true, mode: 'notification' } as Calendar;

it('não corta a resposta nem o raciocínio do modelo', async () => {
  const long = Array.from({ length: 400 }, (_, index) => `${index + 1}. Despertador das ${String(index % 24).padStart(2, '0')}:00`).join('\n');
  const respond = vi.fn<Respond>().mockResolvedValueOnce(answer(long, { reasoning: 'r'.repeat(12_000) }));
  const result = await answerChat({ respond, encode, summary: '', recent: [user('Liste tudo')], now, eventId: 'fixture' });
  expect(long.length).toBeGreaterThan(10_000);
  expect(result.text).toBe(long);
  expect(result.reasoning).toHaveLength(12_000);
  expect(respond.mock.calls[0][0]).not.toHaveProperty('max_tokens');
});

it('aceita texto do usuário e lotes de qualquer tamanho', async () => {
  const items = Array.from({ length: 150 }, (_, index) => ({ title: `Alarme ${index}`, startTime: `${String(index % 24).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`,
    weekdays: [1, 2, 3, 4, 5], enabled: true, sound: null, vibrate: null, snooze: null, ringMinutes: null, rampSeconds: null, group: null }));
  const call = { id: 'lote', name: 'create_alarms', arguments: JSON.stringify({ items }) };
  expect(call.arguments.length).toBeGreaterThan(65_536 / 4);
  const agenda: AgendaTools = {
    read: vi.fn(),
    batch: vi.fn(async (tool, input) => prepareBatch(tool, input, { now, calendars: [calendar], defaults: creationDefaults(), newId: () => crypto.randomUUID(), records: new Map() })),
  };
  const respond = vi.fn<Respond>().mockResolvedValueOnce(calling(call));
  const text = 'Crie estes despertadores. '.repeat(1_000);
  const result = await answerChat({ respond, encode, summary: '', recent: [user(text)], now, eventId: 'fixture', agenda });
  expect(respond.mock.calls[0][0].messages.slice(1)).toEqual([{ role: 'user', content: `[2027-01-04T16:20, segunda-feira] ${text}`.trim() }]);
  expect(result.batch?.items.filter(item => !item.problem)).toHaveLength(150);
  // The batch status in the history lists every item, not only the first ones.
  expect(contextText({ ...result, text: 'ok' }).match(/^- criar/gm)).toHaveLength(150);
});

it('devolve resultado grande em página de itens inteiros, com como pedir o resto', () => {
  const results = Array.from({ length: 900 }, (_, index) => ({ id: `id${index}`, title: `Compromisso ${index} `.padEnd(160, '.') }));
  const reduced = JSON.parse(reduceToolOutput({ ok: true, total: 2_000, offset: 0, shown: 900, nextOffset: 900, note: 'Continue com offset 900.', results },
    (returned, total) => `Vieram ${returned} de ${total}; repita com offset ${returned}.`, 50_000));
  expect(reduced.results.length).toBeLessThan(900);
  expect(reduced.results.length).toBeGreaterThan(200);
  // Whole records only: every value is exactly what was found.
  reduced.results.forEach((item: { id: string; title: string }, index: number) => expect(item).toEqual(results[index]));
  expect(reduced.page).toMatchObject({ returned: reduced.results.length, total: 900, complete: false,
    guidance: `Vieram ${reduced.results.length} de 900; repita com offset ${reduced.results.length}.` });
  // The way on from the whole page would skip what did not fit.
  expect(JSON.stringify(reduced)).not.toContain('offset 900');
  expect(reduced).not.toHaveProperty('nextOffset');
  const small = { ok: true, results: results.slice(0, 3) };
  expect(reduceToolOutput(small, () => '')).toBe(JSON.stringify(small));
});

it('pagina a busca grande no laço e diz o offset seguinte ao modelo', async () => {
  const results = Array.from({ length: 1_200 }, (_, index) => ({ id: `id${index}`, title: `Compromisso ${index} `.padEnd(120, '.') }));
  const agenda: AgendaTools = { read: vi.fn(async () => ({ total: 1_200, offset: 40, shown: 1_200, results })), batch: vi.fn() };
  const search = { id: 'busca', name: 'search', arguments: '{"offset":40}' };
  const respond = vi.fn<Respond>().mockResolvedValueOnce(calling(search)).mockResolvedValueOnce(answer('Pronto.'));
  await answerChat({ respond, encode, summary: '', recent: [user('Tudo de 2027')], now, eventId: 'fixture', agenda });
  const output = (respond.mock.calls[1][0].messages.at(-1) as { content: string }).content;
  const page = JSON.parse(output);
  expect(page.page.guidance).toContain(`offset ${40 + page.results.length}`);
  expect(page.results[0]).toEqual(results[0]);
});

it('compacta só as mensagens antigas e mantém a mais nova inteira', () => {
  const messages: Message[] = [user('a'.repeat(40_000)), reply('b'.repeat(40_000)), user('c'.repeat(8_000)), reply('d'.repeat(8_000)), user('Agora isto')];
  expect(contextTokens('', messages)).toBeGreaterThan(24_000);
  const { older, recent } = splitForCompaction(messages, 6_000);
  expect(older).toEqual(messages.slice(0, 2));
  expect(recent).toEqual(messages.slice(2));
  // A document counts too: a long one goes to the summary instead of going again with every message.
  const contract: Message = { ...user('Leia'), attachments: [{ kind: 'file', key: 'contrato.txt', name: 'contrato.txt', mime: 'text/plain', size: 1_600_000 }] };
  expect(contextTokens('', [contract, reply('Li.'), user('E amanhã?')])).toBeGreaterThan(compactionTriggerTokens);
  expect(splitForCompaction([contract, reply('Li.'), user('E amanhã?')]).older).toEqual([contract]);
  // Even a huge newest message stays whole.
  expect(splitForCompaction([user('x'), user('y'.repeat(100_000))], 6_000).recent).toHaveLength(1);
});

it('não corta o resumo e pede economia de tokens no prompt', async () => {
  const summary = 's'.repeat(9_000);
  const respond = vi.fn<Respond>().mockResolvedValueOnce(answer(summary));
  await expect(compactConversation(respond, '', [user('Oi')], encode)).resolves.toEqual({ summary });
  expect(respond.mock.calls[0][0]).not.toHaveProperty('max_tokens');
  const prompt = systemPrompt(now);
  // The start of every request is the same, so the provider reuses it; the time goes with each message.
  expect(systemPrompt(now.plus({ minutes: 7 }))).toBe(prompt);
  expect(prompt).toContain('Economize tokens sem perder dados');
  expect(prompt).not.toMatch(/até 60|até 3500/);
});
