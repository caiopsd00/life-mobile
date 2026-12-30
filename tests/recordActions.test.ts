import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Entry } from '../core/model';

const mocks = vi.hoisted(() => ({ calls: [] as string[], googleFails: false, asking: [] as string[] }));
vi.mock('../core/googleCalendar/sync', () => ({ stopGoogleCreation: async () => undefined }));
vi.mock('../core/googleCalendar/eventActions', () => ({ removeGoogleEvent: async (id: string) => {
  if (mocks.googleFails) throw new Error('Sem internet.');
  mocks.calls.push(`google ${id}`);
} }));
vi.mock('../core/storage', () => ({ deleteEntry: async (id: string) => { mocks.calls.push(`life ${id}`); },
  loadDecorationRemovals: async () => mocks.asking.map(code => ({ code })),
  forgetDecorationRemoval: async (code: string) => { mocks.calls.push(`respondida ${code}`); }, restoreDecorationRemoval: async ({ code }: { code: string }) => { mocks.calls.push(`de volta ${code}`); } }));

import { freshEntry } from '../core/model/entries';
import { recordActions } from '../core/records/recordActions';
import { runWith } from './support/device';

runWith({ newId: () => 'novo', choices: { read: async () => 'https://painel.exemplo.ts.net/' } });

const nothing = () => undefined;
const records = recordActions({ write: async job => { await job(); }, refresh: nothing, reload: async () => undefined, calendars: [], sendOutbox: nothing, syncNow: nothing, seriesContinued: nothing });
const decoration: Entry = { ...freshEntry('decoracao', 'domo', '2027-01-12'), googleSource: 'g', description: 'Decoração do Código Airbnb: HMANA' };
let panelUp = true;
/** How many times the panel was called, also while it was off. */
let asked = 0;

beforeEach(() => {
  mocks.calls = []; mocks.googleFails = false; panelUp = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    asked++;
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
  mocks.calls = []; panelUp = false; asked = 0;
  await records.remove(decoration, undefined, { code: 'HMANA', counted: true });
  await vi.waitFor(() => expect(asked).toBe(1));
  panelUp = true;
  await records.remove({ ...decoration, id: 'reserva', description: 'Código Airbnb: HMANA' });
  await records.remove({ ...decoration, id: 'local', googleSource: undefined });
  expect(mocks.calls).toEqual(['google decoracao', 'google reserva', 'life local']);
  // Still on its way to Google, it would only seem deleted.
  await expect(records.remove({ ...decoration, googleSource: undefined, googlePending: {} as Entry['googlePending'] })).rejects.toThrow(/ainda está indo para o Google/);
});

it('tira do faturamento a decoração excluída no Google só quando ele responde e o painel confirma, com volta', async () => {
  const removal = { code: 'HMANA', sourceId: 'g', eventId: 'e', title: 'Decoração R$100 (Ana)', day: '2027-01-12' };
  const told = (counted: boolean) => `painel /api/money/decoration {"code":"HMANA","counted":${counted},"cancelled":true}`;
  mocks.asking = ['HMANA'];
  panelUp = false;
  await expect(records.settleDecoration(removal, false)).rejects.toThrow(/Não consegui falar com o painel/);
  expect(mocks.calls).toEqual([]);
  // Kept in the revenue, the answer does not depend on the panel.
  asked = 0;
  await records.settleDecoration(removal, true);
  await vi.waitFor(() => expect(asked).toBe(1));
  expect(mocks.calls).toEqual(['respondida HMANA']);
  mocks.calls = []; panelUp = true;
  const undo = await records.settleDecoration(removal, false);
  await undo!();
  expect(mocks.calls).toEqual([told(false), 'respondida HMANA', told(true), 'de volta HMANA']);
});
