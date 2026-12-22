import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Entry } from '../src/model';

const mocks = vi.hoisted(() => ({ calls: [] as string[], googleFails: false }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'novo' }));
vi.mock('../src/airDomo/addressStore', () => ({ readPanelAddress: async () => 'https://painel.exemplo.ts.net/' }));
vi.mock('../src/googleCalendar/sync', () => ({ stopGoogleCreation: async () => undefined }));
vi.mock('../src/googleCalendar/eventActions', () => ({ removeGoogleEvent: async (id: string) => {
  if (mocks.googleFails) throw new Error('Sem internet.');
  mocks.calls.push(`google ${id}`);
} }));
vi.mock('../src/storage', () => ({ deleteEntry: async (id: string) => { mocks.calls.push(`life ${id}`); } }));

import { freshEntry } from '../src/model/entries';
import { recordActions } from '../src/workspace/recordActions';

const nothing = () => undefined;
const records = recordActions({ write: async job => { await job(); }, refresh: nothing, reload: async () => undefined, calendars: [], sendOutbox: nothing, syncNow: nothing, seriesContinued: nothing });
const decoration: Entry = { ...freshEntry('decoracao', 'domo', '2027-01-12'), googleSource: 'g', description: 'Decoração do Código Airbnb: HMANA' };
let panelUp = true;

beforeEach(() => {
  mocks.calls = []; mocks.googleFails = false; panelUp = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!panelUp) throw new TypeError('Network request failed');
    mocks.calls.push(`painel ${new URL(url).pathname} ${String(init.body)}`);
    return Response.json({ ok: true });
  });
});
afterEach(() => vi.unstubAllGlobals());

it('exclui a decoração do faturamento antes da agenda, e nada muda sem o painel', async () => {
  const out = { code: 'HMANA', counted: false };
  await records.remove(decoration, undefined, out);
  expect(mocks.calls).toEqual(['painel /api/money/decoration {"code":"HMANA","counted":false,"cancelled":true}', 'google decoracao']);
  mocks.calls = []; mocks.googleFails = true;
  await expect(records.remove(decoration, undefined, out)).rejects.toThrow(/já saiu do faturamento, mas a decoração continua na agenda.*Sem internet/);
  mocks.calls = []; mocks.googleFails = false; panelUp = false;
  await expect(records.remove(decoration, undefined, out)).rejects.toThrow(/Não consegui falar com o painel/);
  expect(mocks.calls).toEqual([]);
});

it('mantida no faturamento, a decoração sai da agenda mesmo com o painel fora, e os outros compromissos não falam com ele', async () => {
  await records.remove(decoration, undefined, { code: 'HMANA', counted: true });
  await vi.waitFor(() => expect(mocks.calls).toEqual(['google decoracao', 'painel /api/money/decoration {"code":"HMANA","counted":true,"cancelled":true}']));
  mocks.calls = []; panelUp = false;
  await records.remove(decoration, undefined, { code: 'HMANA', counted: true });
  panelUp = true;
  await records.remove({ ...decoration, id: 'reserva', description: 'Código Airbnb: HMANA' });
  await records.remove({ ...decoration, id: 'local', googleSource: undefined });
  expect(mocks.calls).toEqual(['google decoracao', 'google reserva', 'life local']);
  // Still on its way to Google, it would only seem deleted.
  await expect(records.remove({ ...decoration, googleSource: undefined, googlePending: {} as Entry['googlePending'] })).rejects.toThrow(/ainda está indo para o Google/);
});
