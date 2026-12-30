import { expect } from 'vitest';
import type { MirrorBatch } from '../../core/protocol/mirrorFormat';

/**
 * What the Life installed on the phone says to the server and what it reads of each answer, as written by the APK of 30/12/2026, with
 * made-up data. The server is updated without waiting for the next APK, so it has to go on taking this as it is. With each APK the user
 * approves, these become what that one says; until then, nothing here changes for a change of the server to pass.
 */
export type Told = {
  /** The step released on the server by then. */
  step: number; method: string; path: string; body?: object | Uint8Array; status?: number;
  /** What it reads of the answer; a text, when a file comes. */
  reads: object | string;
  /** What it says back later on, by the name it has here, `<name>`, and in the answer. */
  keeps?: Record<string, string>;
};
/** The file of its database, as it goes in a copy. */
type Database = { bytes: Uint8Array; sha256: string; counts: Record<string, number> };

const line = '0123456789abcdef0123456789abcdef';
const version = 25;
const me = 'eu@exemplo.com';
const family = 'familia@group.calendar.google.com';
const entry = (id: string, calendarId: string | null, more: object) => JSON.stringify({ id, calendarId, kind: 'event', title: id, startDay: '2035-03-05', endDay: '2035-03-05', startTime: '10:00', endTime: '11:00', zone: 'America/Sao_Paulo', allDay: false,
  frequency: 'none', interval: 1, weekdays: [], until: '', mode: 'silent', offsets: [], alarmTime: '09:00', enabled: true, sound: 'default', vibrate: true, snooze: 10, ringMinutes: 5, skipDay: '', guests: '', meeting: '', location: '',
  description: '', attachment: '', color: '', visibility: 'default', busy: true, completed: [], notifyWithAlarm: false, notificationTime: '00:00', ...more });
const calendars = [{ id: 'casa', body: JSON.stringify({ id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent', visible: true }) },
  { id: 'familia', body: JSON.stringify({ id: 'familia', name: 'Família', color: '#60a5fa', mode: 'silent', visible: true, imported: true, googleSource: family }) }];
const lunch = (title: string) => ({ id: 'almoco', calendar_id: 'familia', body: entry('almoco', 'familia', { title, googleSource: family, googleEventId: 'almoco' }) });
/** A row of each table, with every column it has there. */
const changes: MirrorBatch['changes'] = [
  ...calendars.map(row => ['calendars', [row.id], row] as MirrorBatch['changes'][number]),
  ['entries', ['almoco'], lunch('Almoço')],
  ['entries', ['remedio'], { id: 'remedio', calendar_id: null, body: entry('remedio', null, { kind: 'alarm', title: 'Remédio' }) }],
  ['google_accounts', [me], { email: me, synced_at: 1_798_000_000_000, problem: null, can_create: 1, contacts_enabled: 0, directory_enabled: 0 }],
  ['google_sources', [family], { id: family, account_email: me, rank: 4, sync_token: '3', write_email: me, primary_account_email: null, meet_supported: 0, reminder_defaults: '[]', missing_since: null }],
  ['google_events', [family, 'almoco'], { source_id: family, event_id: 'almoco', body: JSON.stringify({ id: 'almoco', status: 'confirmed', iCalUID: 'almoco@google.com', etag: '"1"', summary: 'Almoço',
    start: { dateTime: '2035-03-05T10:00:00-03:00' }, end: { dateTime: '2035-03-05T11:00:00-03:00' } }) }],
  ['google_creations', [me, 'criado'], { source_id: me, remote_id: 'criado', entry_id: 'criado', confirmed: 1, canonical_id: null }],
  ['google_outbox', ['criado'], { entry_id: 'criado', body: '{}', attempted: 0, blocked: 0, problem: null, invite_email: null }],
  ['display_settings', [1], { id: 1, body: '{}' }],
  ['assistant_messages', [1], { id: 1, profile: 'perfil', account: 'conta', at: 1_798_000_000_000, body: JSON.stringify({ role: 'user', text: 'Pergunta', attachments: [] }) }],
  ['assistant_memory', ['perfil', 'conta'], { profile: 'perfil', account: 'conta', summary: 'Resumo', through_id: 1 }],
  ['assistant_costs', ['perfil', 'conta', 1], { profile: 'perfil', account: 'conta', message_id: 1, at: 1_798_000_000_000, model: 'teste', total: 0.5 }],
  ['decoration_removals', ['HMTESTE'], { code: 'HMTESTE', source_id: family, event_id: 'enfeite', title: 'Decoração', day: '2035-03-05', confirmed: 1 }],
  ['review_progress', ['agenda'], { screen: 'agenda', body: '{}' }],
  ['life_settings', ['assistente'], { id: 'assistente', body: '{}' }],
  ['alarm_orders', [1], { id: 1, at: 1_798_000_000_000, name: 'plan', args: '[]', result: 1 }],
];
const to = changes.length;
const phone = { zone: 'America/Sao_Paulo', workspace: {}, profile: 'perfil', accounts: [me], preferences: { 'life.alarm.next-only.v1': '1' }, alarms: { snoozes: [], heldRings: [], dispensed: [], dismissals: [], reactivated: [],
  quiet: { standalone: true, agendas: true, except: ['remedio'], domo: ['aprovar'], until: 2_056_800_000_000, kept: [{ source: 'almoco', at: 2_056_700_000_000, title: 'Almoço' }] } } };
const sides = [{ part: family, side: 'server', epoch: 1 }, { part: 'life', side: 'server', epoch: 1 }];
const given = [{ ...sides[0], side: 'phone', epoch: 2 }, sides[1]];
/** The two agendas, compared by the hash the phone makes of them. */
const agendas = { line, cursor: to, table: 'calendars', columns: ['id', 'body'], hash: '6d726b3f8d5eba574e95b49b2658846a5a10de93d7a073b77456d67a0c8b240f' };
/** How it goes on with the server, with nothing new to say. */
const talk = { line, version, from: to, to, last: true, changes: [], asked: [], sides, seen: { line: '<server>', cursor: '<upto>' } };
const heard = { cursor: to, answered: [], sides, line: '<server>', upto: expect.any(Number), more: false, rows: expect.any(Array), handed: [], accounts: [{ email: me, syncedAt: null, problem: expect.toBeOneOf([null, expect.any(String)]) }] };
const steps = { phases: expect.arrayContaining([{ id: 1, title: expect.any(String), text: expect.any(String), state: 'done', note: expect.any(String), actions: [{ kind: 'copy', label: expect.any(String) }, { kind: 'restore', label: expect.any(String) }] }]) };
const ok = { ok: true };

export const phoneInUse = (database: Database): Told[] => [
  // A safety copy, and what it takes to go back to one.
  { step: 1, method: 'GET', path: 'fases', reads: { phases: expect.arrayContaining([expect.objectContaining({ id: 1, state: 'ready', actions: [{ kind: 'copy', label: expect.any(String) }] })]) } },
  { step: 1, method: 'POST', path: 'copia', body: { files: [{ name: 'life.db', bytes: database.bytes.length, sha256: database.sha256 }, { name: 'anexos/00000000-0000-4000-8000-000000000001.pdf', bytes: 5, sha256: 'be9ae4ef7a2251bda1b46cbf7d43acb2ccee6cb1cefab613eb4e38f45336bd04' }],
    counts: database.counts, preferences: { 'life.profile': JSON.stringify({ id: 'perfil', name: 'Perfil de teste', email: me }) }, beforeRestore: true }, reads: { id: expect.any(String) }, keeps: { copy: 'id' } },
  { step: 1, method: 'PUT', path: 'copia/<copy>?arquivo=0&de=0', body: database.bytes, reads: ok },
  { step: 1, method: 'PUT', path: 'copia/<copy>?arquivo=1&de=0', body: new TextEncoder().encode('anexo'), reads: ok },
  { step: 1, method: 'POST', path: 'copia/<copy>/fim', reads: { name: expect.any(String) }, keeps: { name: 'name' } },
  { step: 1, method: 'GET', path: 'copias', reads: { copies: [{ name: '<name>', at: expect.any(Number), version, counts: database.counts, beforeRestore: true }] } },
  { step: 1, method: 'GET', path: 'copia/<name>', reads: { files: [{ name: 'life.db', bytes: database.bytes.length, sha256: database.sha256 }, expect.objectContaining({ name: 'anexos/00000000-0000-4000-8000-000000000001.pdf' })], preferences: { 'life.profile': expect.any(String) } } },
  { step: 1, method: 'GET', path: 'copia/<name>?arquivo=1&de=0', reads: 'anexo' },
  { step: 1, method: 'GET', path: 'copia/<name>?arquivo=1&de=5', reads: '' },
  // Each step refused before its time: it goes by these very words.
  { step: 3, method: 'POST', path: 'espelho', body: { line, version, from: -1, to: -1, last: false, changes: [] }, status: 400, reads: { error: 'Esta fase ainda não foi liberada.' } },

  // Each change told, and the two compared.
  { step: 4, method: 'POST', path: 'espelho', body: { line, version, from: -1, to: -1, last: false, changes: [] }, reads: { cursor: 0 } },
  { step: 4, method: 'POST', path: 'espelho', body: { line, version, from: 0, to, last: true, changes, phone }, reads: { cursor: to, check: true } },
  { step: 4, method: 'POST', path: 'espelho/conferir', body: agendas, reads: { same: true } },
  { step: 4, method: 'POST', path: 'espelho/conferir', body: { ...agendas, after: ['casa'], upto: ['familia'], hash: 'outro', rows: [calendars[1]] }, reads: { same: false } },
  { step: 4, method: 'POST', path: 'espelho/conferir', body: { ...agendas, cursor: 1 }, reads: { same: false, stale: true } },
  { step: 4, method: 'POST', path: 'espelho/conferido', body: { line, rows: to }, reads: ok },
  { step: 4, method: 'POST', path: 'fases/4', body: { action: 'Conferir agora' }, reads: ok },
  { step: 4, method: 'GET', path: 'fases', reads: steps },
  { step: 4, method: 'POST', path: 'troca', body: { ...talk, sides: [] }, status: 400, reads: { error: 'Esta fase ainda não foi liberada.' } },

  // The two going on with one Life: first it hears from the server, then everything goes, and only then something passes.
  { step: 5, method: 'POST', path: 'espelho', body: { line, version, from: to, to, last: true, changes: [] }, reads: { cursor: to, exchange: true } },
  { step: 5, method: 'POST', path: 'troca', body: { line, version, from: -1, to: -1, last: false, changes: [], asked: [], sides: [] }, reads: { ...heard, cursor: 0, sides: [], line: expect.any(String) }, keeps: { server: 'line', upto: 'upto' } },
  { step: 5, method: 'POST', path: 'troca', body: { ...talk, from: 0, changes, phone, sides: [] }, reads: { ...heard, sides: [] }, keeps: { upto: 'upto' } },
  { step: 5, method: 'POST', path: 'troca/conferir', body: { ...agendas, seen: talk.seen }, reads: { same: true } },
  { step: 5, method: 'POST', path: 'troca/conferido', body: { line, rows: to }, reads: ok },
  { step: 5, method: 'POST', path: 'fases/5', body: { action: 'Conferir agora' }, reads: ok },
  { step: 5, method: 'POST', path: 'troca', body: { ...talk, sides: [] }, reads: { ...heard, sides: [], check: true } },
  { step: 5, method: 'POST', path: 'troca', body: talk, reads: heard, keeps: { upto: 'upto' } },
  { step: 5, method: 'GET', path: 'fases', reads: steps },
  // A change to what the server keeps, one it does not make, and a question that waits for news.
  { step: 5, method: 'POST', path: 'troca', body: { ...talk, asked: [{ id: 1, rows: [['entries', ['almoco'], lunch('Almoço'), lunch('Jantar')]] }] }, reads: { ...heard, answered: [{ id: 1 }] }, keeps: { upto: 'upto' } },
  { step: 5, method: 'POST', path: 'troca', body: { ...talk, asked: [{ id: 2, rows: [['entries', ['almoco'], lunch('Almoço'), lunch('Ceia')]] }] }, reads: { ...heard, answered: [{ id: 2, refused: expect.any(String) }], rows: expect.arrayContaining([['entries', ['almoco'], expect.objectContaining({ id: 'almoco', calendar_id: 'familia' })]]) }, keeps: { upto: 'upto' } },
  { step: 5, method: 'POST', path: 'troca', body: { ...talk, wait: 50 }, reads: heard },
  // Asked by the Life's Android part, with the app closed.
  { step: 5, method: 'GET', path: 'troca/marca', reads: { line: '<server>', mark: expect.any(Number) } },
  { step: 5, method: 'PUT', path: 'anexos/00000000-0000-4000-8000-000000000001.pdf', body: new TextEncoder().encode('anexo'), reads: ok },
  { step: 5, method: 'GET', path: 'anexos', reads: { keys: ['00000000-0000-4000-8000-000000000001.pdf'] } },
  { step: 5, method: 'GET', path: 'anexos/00000000-0000-4000-8000-000000000001.pdf', reads: 'anexo' },
  // What cannot wait. For what is not there, the answer is about the record, and not that the server does not know the request.
  { step: 5, method: 'POST', path: 'vida/sendQueuedGoogleCreation', body: { id: 'pedido-1', args: [] }, reads: { result: expect.anything() } },
  { step: 5, method: 'POST', path: 'vida/stopGoogleCreation', body: { id: 'pedido-2', args: ['almoco'] }, status: 400, reads: { error: expect.stringContaining('evento') } },
  { step: 5, method: 'POST', path: 'vida/createMeetForGoogleEvent', body: { id: 'pedido-3', args: ['nenhum', 'conferencia'] }, status: 400, reads: { error: expect.stringContaining('evento') } },
  { step: 5, method: 'POST', path: 'vida/moveGoogleEventToAgenda', body: { id: 'pedido-4', args: ['nenhum', 'casa', false] }, status: 400, reads: { error: expect.stringContaining('evento') } },
  { step: 5, method: 'POST', path: 'vida/removeGoogleEvent', body: { id: 'pedido-5', args: ['nenhum', { $: 'nothing' }, false] }, status: 400, reads: { error: expect.stringContaining('evento') } },
  // The way back: a copy of what the server has, and each part given back.
  { step: 5, method: 'POST', path: 'troca/copia', reads: { name: expect.any(String) } },
  { step: 5, method: 'POST', path: 'troca/devolver', body: { parts: [family] }, reads: ok },
  { step: 5, method: 'POST', path: 'troca', body: talk, reads: { ...heard, sides: given } },
];
