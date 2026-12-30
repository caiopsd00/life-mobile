import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { type MirrorBatch, mirrored, mirrorTables } from '../core/protocol/mirrorFormat';
import { migrate } from '../core/storage/migrations';
import { putRow } from '../core/storage/rows';
import { overDatabase } from '../server/database';
import { put } from '../server/mirror';
import { openSide, type Side, twoSides } from './support/twoSides';

afterEach(() => vi.restoreAllMocks());

const day = '2035-03-05';
const titles = async (side: Side) => {
  const { revision } = await side.storage.loadOverview();
  return (await side.storage.loadEntriesBetween('0001-01-01', '9999-12-31', revision)).map(entry => entry.title).sort();
};
const entry = async (side: Side, title: string) => {
  const { revision } = await side.storage.loadOverview();
  return (await side.storage.loadEntriesBetween('0001-01-01', '9999-12-31', revision)).find(item => item.title === title)!;
};
const add = (side: Side, title: string, fields = {}) => side.storage.saveEntry({ ...side.model.freshEntry(title.toLowerCase(), null, day, 'event'), title, startTime: '10:00', endTime: '11:00', endDay: day, ...fields });
const many = { id: 'muitos', name: 'Muitos', color: '#00ff00', mode: 'silent', visible: true } as const;
/** At once, as from a file. */
const addMany = (side: Side, count: number) => side.storage.importCalendars([{ calendar: { ...many }, ignored: 0, groups: Array.from({ length: count }, (_, number) =>
  [{ ...side.model.freshEntry(`c${number}`, many.id, day, 'event'), title: `Compromisso ${number}` }]) }]);
const refused = async (side: Side) => (await side.phone.readWaiting()).refused.map(({ text }) => text);

it('sem nada passado, o servidor só acompanha o celular; depois de passar, cada lado muda e o outro recebe', async () => {
  const life = await twoSides();
  await add(life.phone, 'Dentista');
  await life.talk();
  life.expectSame();
  // What is still the phone's is not changed on the computer.
  await expect(add(life.server, 'Não pode')).rejects.toThrow('cuidado pelo celular');
  expect(await titles(life.server)).toEqual(['Dentista']);

  await life.pass(['life']);
  await add(life.server, 'Do computador');
  await add(life.phone, 'Do celular');
  await life.talk();
  life.expectSame();
  expect(await titles(life.phone)).toEqual(['Dentista', 'Do celular', 'Do computador']);
  await life.phone.storage.deleteEntry('dentista');
  await life.server.storage.saveEntry({ ...await entry(life.server, 'Do celular'), title: 'Mudou lá' });
  await life.talk();
  life.expectSame();
  expect(await titles(life.phone)).toEqual(['Do computador', 'Mudou lá']);

  // Given back, it is the phone's again, and the computer only watches.
  await life.server.server.returnToPhone(['life']);
  await add(life.phone, 'Antes de saber');
  await life.talk();
  await add(life.phone, 'Depois de saber');
  await expect(add(life.server, 'Não pode')).rejects.toThrow('cuidado pelo celular');
  await life.talk();
  life.expectSame();
  expect(await titles(life.server)).toEqual(['Antes de saber', 'Depois de saber', 'Do computador', 'Mudou lá']);
});

it('de uma parte que o servidor não conhece, nada do que o celular mandou junto fica pela metade', async () => {
  const life = await twoSides();
  await life.talk();
  await add(life.phone, 'Dentista');
  const request = await life.phone.phone.readExchange(life.cursor, 60, false);
  const later = { ...request, changes: [...request.changes, ['tabela_nova', ['x'], { id: 'x' }]] as typeof request.changes };
  await expect(life.server.server.answerExchange(later)).rejects.toThrow('uma parte que o servidor não conhece');
  expect(await titles(life.server)).toEqual([]);
  await life.talk();
  life.expectSame();
});

it('junta o que cada lado mudou no mesmo compromisso e recusa, com aviso, só o que os dois mudaram', async () => {
  const life = await twoSides();
  await add(life.phone, 'Reunião');
  await add(life.phone, 'Remédio', { frequency: 'daily', until: '2035-03-20' });
  await life.pass(['life']);
  const change = async (side: Side, title: string, fields: object) => {
    const before = await entry(side, title);
    await side.storage.saveEntry({ ...before, ...fields }, before);
  };
  await change(life.phone, 'Reunião', { location: 'Sala 2' });
  await change(life.server, 'Reunião', { description: 'Levar o contrato' });
  // Each day of a series is a choice of its own.
  await change(life.phone, 'Remédio', { occurrenceStatuses: { '2035-03-06': 'done' }, completed: ['2035-03-06'] });
  await change(life.server, 'Remédio', { occurrenceStatuses: { '2035-03-07': 'done' }, completed: ['2035-03-07'] });
  await life.talk();
  life.expectSame();
  expect(await entry(life.phone, 'Reunião')).toMatchObject({ location: 'Sala 2', description: 'Levar o contrato' });
  expect(await entry(life.phone, 'Remédio')).toMatchObject({ occurrenceStatuses: { '2035-03-06': 'done', '2035-03-07': 'done' }, completed: ['2035-03-07', '2035-03-06'] });
  expect(await refused(life.phone)).toEqual([]);
  // Open on the phone while the computer changed it: only what was changed here goes over it.
  const open = await entry(life.phone, 'Reunião');
  await change(life.server, 'Reunião', { location: 'Sala 1' });
  await life.talk();
  await life.phone.storage.saveEntry({ ...open, color: '#00ff00' }, open);
  await life.talk();
  life.expectSame();
  expect(await entry(life.server, 'Reunião')).toMatchObject({ location: 'Sala 1', color: '#00ff00' });

  // Both changed the time: the phone's does not go in, and it is told. What it changed after that in something else does.
  await change(life.server, 'Reunião', { startTime: '15:00', endTime: '16:00' });
  await change(life.phone, 'Reunião', { startTime: '08:00', endTime: '09:00' });
  await add(life.phone, 'Sem relação');
  await change(life.phone, 'Reunião', { location: 'Sala 3' });
  await life.talk();
  life.expectSame();
  expect(await entry(life.phone, 'Reunião')).toMatchObject({ startTime: '15:00', location: 'Sala 3' });
  expect(await titles(life.phone)).toContain('Sem relação');
  expect(await refused(life.phone)).toEqual([expect.stringContaining('“Reunião” também mudou no computador')]);

  // Gone on the computer: what the phone changed in it meanwhile has nowhere to go.
  await life.server.storage.deleteEntry('reunião');
  await change(life.phone, 'Reunião', { color: '#ff0000' });
  await life.talk();
  life.expectSame();
  expect((await refused(life.phone)).at(-1)).toContain('não existe mais');
});

it('não perde nem repete nada com mensagens perdidas e com os dois lados fechando no meio', async () => {
  const life = await twoSides();
  await life.pass(['life']);
  await add(life.phone, 'Um');
  await life.talk(() => 'answer');
  // The server made it, and the phone does not know: more changes over it, and it asks again.
  await life.phone.storage.saveEntry({ ...await entry(life.phone, 'Um'), title: 'Um e meio' });
  await life.reopen('server');
  await life.reopen('phone');
  await life.talk(() => 'answer');
  await add(life.server, 'Dois');
  await life.talk(() => 'request');
  await life.talk();
  life.expectSame();
  expect(await titles(life.phone)).toEqual(['Dois', 'Um e meio']);
  expect(await refused(life.phone)).toEqual([]);

  // A refusal whose answer is lost is still told.
  await life.server.storage.saveEntry({ ...await entry(life.server, 'Dois'), title: 'Dois no computador' });
  await life.phone.storage.saveEntry({ ...await entry(life.phone, 'Dois'), title: 'Dois no celular' });
  await life.talk(() => 'answer');
  await life.phone.storage.saveEntry({ ...await entry(life.phone, 'Dois no celular'), location: 'Aqui' });
  await life.talk();
  life.expectSame();
  expect(await entry(life.phone, 'Dois no computador')).toMatchObject({ location: 'Aqui' });
  expect(await refused(life.phone)).toEqual([expect.stringContaining('também mudou')]);
});

it('os Padrões e a conversa com o Assistente são dos dois; como as telas aparecem é de cada um', async () => {
  const { creationDefaults } = await import('../core/settings/creationDefaults');
  const { defaultDisplaySettings } = await import('../core/settings/displaySettings');
  const life = await twoSides();
  const snooze = (minutes: number) => creationDefaults({ alarm: { snooze: minutes } });
  const list = { ...defaultDisplaySettings, agenda: { ...defaultDisplaySettings.agenda, view: 'list' as const }, defaults: snooze(7) };
  await life.phone.storage.saveDisplaySettings(list);
  await life.pass(['life']);
  await life.server.storage.saveDefaults(snooze(12));
  await life.talk();
  expect(await life.phone.storage.loadDisplaySettings()).toMatchObject({ agenda: { view: 'list' }, defaults: { alarm: { snooze: 12 } } });
  // A screen of the phone still open on what they were does not take them back.
  await life.phone.storage.saveDisplaySettings({ ...list, agenda: defaultDisplaySettings.agenda }, list);
  await life.talk();
  expect(await life.server.storage.loadDisplaySettings()).toMatchObject({ agenda: { view: defaultDisplaySettings.agenda.view }, defaults: { alarm: { snooze: 12 } } });

  // Nor does one where something else of them was chosen: each choice stays as it was last made.
  const shown = { ...list, defaults: snooze(12) };
  await life.server.storage.saveDefaults(snooze(20));
  await life.talk();
  const chosen = creationDefaults({ alarm: { snooze: 12, vibrate: false }, event: { offsets: [30] } });
  expect(await life.phone.storage.saveDisplaySettings({ ...list, defaults: chosen }, shown)).toEqual(creationDefaults({ alarm: { snooze: 20, vibrate: false }, event: { offsets: [30] } }));
  await life.talk();
  expect((await life.server.storage.loadDisplaySettings())?.defaults).toMatchObject({ alarm: { snooze: 20, vibrate: false }, event: { offsets: [30] } });

  const scope = { profile: 'eu', account: 'conta' };
  const say = (side: Side, text: string) => side.storage.startChatTurn(scope, { role: 'user', text, attachments: [] });
  const there = await say(life.server, 'Do computador');
  const here = await say(life.phone, 'Do celular');
  await life.talk();
  life.expectSame();
  const page = async (side: Side) => (await side.storage.readChatPage(scope)).messages;
  expect((await page(life.phone)).map(({ id }) => id)).toEqual([here.pending.id, here.sent.id, there.pending.id, there.sent.id]);
  // An answer is only taken as interrupted where it was being written, or when nothing more is heard of it.
  const { canAskAgain } = await import('../core/assistant/history');
  const { device } = await import('../core/device');
  const interrupted = async (place: typeof device.place) => { device.place = place; return (await page(life.phone)).filter(message => canAskAgain(message)).map(({ id }) => id); };
  expect(await interrupted('phone')).toEqual([here.pending.id]);
  expect(await interrupted('computer')).toEqual([there.pending.id]);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
  expect(await interrupted('phone')).toEqual([here.pending.id, there.pending.id]);
  await life.server.storage.keepAnswering(scope, there.pending.id);
  await life.server.storage.updateChatReply(scope, { ...there.pending, status: 'complete', text: 'Pronto' });
  await life.server.storage.keepAnswering(scope, there.pending.id);
  await life.talk();
  life.expectSame();
  const answer = (await page(life.phone)).find(({ id }) => id === there.pending.id);
  expect(answer).toMatchObject({ status: 'complete', text: 'Pronto' });
  expect(answer).not.toHaveProperty('answering');
});

it('a mesma proposta do Assistente aprovada nos dois vale uma vez, e o que ainda está sendo respondido espera', async () => {
  const life = await twoSides();
  await addMany(life.phone, 0);
  await life.pass(['life']);
  const scope = { profile: 'eu', account: 'conta' };
  const items = ['Um', 'Dois'].map(title => ({ kind: 'event' as const, operation: 'create' as const, entry: { ...life.phone.model.freshEntry(title, many.id, day, 'event'), title } }));
  const { sent, pending } = await life.server.storage.startChatTurn(scope, { role: 'user', text: 'Crie dois', attachments: [] });
  const reply = { ...pending, batch: { state: 'pending' as const, items } };
  await life.server.storage.updateChatReply(scope, { ...reply, batch: { ...reply.batch, items: items.slice(0, 1) } });
  await life.talk();
  await expect(life.phone.storage.resolveAssistantBatch(scope, pending.id, [0])).rejects.toThrow('ainda está terminando');
  await life.server.storage.updateChatReply(scope, { ...reply, status: 'complete', text: 'Revise' });
  await life.talk();
  await life.phone.storage.resolveAssistantBatch(scope, pending.id, [0, 1]);
  await life.server.storage.resolveAssistantBatch(scope, pending.id, [0]);
  await life.talk();
  expect(await titles(life.server)).toEqual(['Um']);
  expect(await refused(life.phone)).toEqual([expect.stringContaining('já tinha sido decidida no computador')]);
  life.expectSame();

  // Cleared on the phone in the middle of an answer, what it cost stays and nothing of it is remembered.
  const next = await life.server.storage.startChatTurn(scope, { role: 'user', text: 'Conte mais', attachments: [] });
  await life.talk();
  await life.phone.storage.clearAssistantChat(scope);
  await life.talk();
  await life.server.storage.saveChatMemory(scope, { summary: 'O que se apagou', through: sent.id });
  await life.server.storage.updateChatReply(scope, { ...next.pending, status: 'complete', text: 'Pronto', cost: { model: 'm', effort: null, steps: 1, usage: { prompt: 0, completion: 0, cached: 0, cacheWrite: 0, reasoning: 0, cost: 2.5 }, total: 2.5 } });
  expect((await life.server.storage.assistantCostRecord(scope)).map(({ total }) => total)).toEqual([2.5]);
  expect((await life.server.storage.chatContext(scope, next.pending.id + 1)).memory.summary).toBe('');
});

it('com um celular novo, ou com o servidor de volta a uma cópia antiga, nada vai nem vem até o usuário escolher com qual continuar', async () => {
  const life = await twoSides();
  await add(life.phone, 'Dentista');
  await life.pass(['life']);
  await add(life.server, 'Do computador');
  await life.talk();
  const [old, both] = [life.phone, life.server.rows()];
  const cursor = life.cursor;

  life.phone = await openSide();
  await life.phone.storage.prepareDatabase();
  await add(life.phone, 'Do celular novo');
  life.cursor = -1;
  expect(await life.talk()).toMatchObject({ apart: true, rows: [], sides: [{ part: 'life', side: 'server' }] });
  expect(life.server.rows()).toEqual(both);
  expect(await titles(life.phone)).toEqual(['Do celular novo']);
  // The other one goes on as if nothing had happened.
  Object.assign(life, { phone: old, cursor });
  await life.talk();
  life.expectSame();

  const [path, kept] = ['life.db', 'antes.db'].map(name => join(life.server.folder, name));
  life.server.ask(`VACUUM INTO '${kept}'`);
  await add(life.server, 'Depois da cópia');
  await life.talk();
  const { seen } = await life.phone.phone.readSeen();
  for (const ending of ['', '-wal', '-shm']) rmSync(`${path}${ending}`, { force: true });
  copyFileSync(kept!, path!);
  await life.reopen('server');
  await life.server.server.beServer(seen.cursor);
  // Even with more changes than the phone knows of.
  for (const title of ['Um', 'Dois', 'Três']) await add(life.server, title);
  await add(life.phone, 'Esperando');
  const answer = await life.talk();
  expect(answer).toMatchObject({ apart: true });
  expect(await titles(life.phone)).toEqual(['Dentista', 'Depois da cópia', 'Do computador', 'Esperando']);
  await life.phone.phone.takeBack(answer!.sides);
  await life.talk();
  life.expectSame();
  expect(await titles(life.server)).toEqual(['Dentista', 'Depois da cópia', 'Do computador', 'Esperando']);
  await expect(add(life.server, 'Não pode')).rejects.toThrow('cuidado pelo celular');
  await life.pass(['life']);
  await add(life.server, 'De novo');
  await life.talk();
  life.expectSame();

  // With nothing left of its database, the server has no word on what it kept: taken as it is, it would empty the phone.
  for (const ending of ['', '-wal', '-shm']) rmSync(`${path}${ending}`, { force: true });
  await life.reopen('server');
  expect(await life.talk()).toMatchObject({ apart: true, sides: [] });
  expect(await titles(life.phone)).toContain('De novo');
  await life.phone.phone.takeBack([]);
  await life.talk();
  life.expectSame();
  expect(await titles(life.server)).toContain('De novo');
});

it('outro Life do mesmo celular que toma o lugar deste no servidor não tira nada daqui: os dois ficam parados até o usuário escolher', async () => {
  const life = await twoSides();
  await add(life.phone, 'Só daqui');
  await life.talk();
  const [own, cursor] = [life.phone, life.cursor];
  const other = await openSide();
  await add(other, 'Do outro');
  Object.assign(life, { phone: other, cursor: -1 });
  await life.pass(['life']);
  const kept = life.server.rows();

  Object.assign(life, { phone: own, cursor });
  const answer = await life.talk();
  expect(answer).toMatchObject({ apart: true, sides: [{ part: 'life', side: 'server' }] });
  expect(life.server.rows()).toEqual(kept);
  expect(await titles(own)).toEqual(['Só daqui']);
  await own.phone.takeBack(answer!.sides);
  await life.talk();
  life.expectSame();
  expect(await titles(life.server)).toEqual(['Só daqui']);

  // Given back to this one, which still does not know: what it has not taken does not go to another, and a new phone can go on alone.
  await life.pass(['life']);
  await add(life.server, 'Do computador');
  await life.server.server.returnToPhone(['life']);
  for (const phone of [other, await openSide()]) {
    Object.assign(life, { phone, cursor: -1 });
    const apart = await life.talk();
    expect(apart).toMatchObject({ apart: true, sides: [{ part: 'life', side: 'phone' }] });
    expect(await titles(life.server)).toEqual(['Do computador', 'Só daqui']);
    if (phone === other) continue;
    await add(phone, 'Do novo');
    await phone.phone.takeBack(apart!.sides);
    await life.talk();
    life.expectSame();
    expect(await titles(life.server)).toEqual(['Do novo']);
  }
});

it('a recusa só aparece no celular quando ele já voltou ao que era, mesmo com muita coisa por chegar', async () => {
  const life = await twoSides();
  await add(life.phone, 'Dentista');
  await life.pass(['life']);
  await life.server.storage.saveEntry({ ...await entry(life.server, 'Dentista'), title: 'Dentista às nove' });
  await life.phone.storage.saveEntry({ ...await entry(life.phone, 'Dentista'), title: 'Dentista às dez' });
  await addMany(life.server, 420);
  const ask = async () => life.server.server.answerExchange(await life.phone.phone.readExchange(life.cursor, 60, false));
  const first = await ask();
  expect(first).toMatchObject({ more: true, answered: [{ refused: expect.stringContaining('também mudou') as string }] });
  await life.phone.phone.takeAnswer(first);
  expect(await refused(life.phone)).toEqual([]);
  expect(await life.phone.phone.takeAnswer(await ask())).toEqual({ left: false, changed: true });
  expect(await refused(life.phone)).toHaveLength(1);
  expect(await titles(life.phone)).toContain('Dentista às nove');
});

it('uma novidade grande só entra inteira no celular, e o que veio dela para os despertadores não se perde com o Life fechado no meio', async () => {
  const life = await twoSides();
  await life.pass(['life']);
  await add(life.server, 'Aula', { frequency: 'weekly' });
  await life.talk();
  const series = await entry(life.server, 'Aula');
  const occurrence = life.server.recurring.recurringOccurrence(series, '2035-03-19')!;
  await life.server.storage.changeRecurringEvent({ series, original: series, occurrence, scope: 'following', newId: 'nova', edited: { ...life.server.recurring.occurrenceDraft(series, occurrence), title: 'Aula nova' } });
  const handed = life.server.ask<{ id: string; former: string }>('SELECT id, former FROM handed');
  expect(handed).not.toEqual([]);
  await addMany(life.server, 420);
  const before = life.phone.rows();
  const ask = async () => life.server.server.answerExchange(await life.phone.phone.readExchange(life.cursor, 60, false));
  const first = await ask();
  expect(first.more).toBe(true);
  await life.phone.phone.takeAnswer(first);
  expect(life.phone.rows()).toEqual(before);
  // The rest is told, and lost with the Life closed: all of it comes again.
  expect(await ask()).toMatchObject({ more: false });
  await life.reopen('phone');
  await life.talk();
  life.expectSame();
  expect(life.phone.ask('SELECT id, former FROM handed')).toEqual(handed);
});

it('retomado no celular, vale o que está nele, também para o que o servidor tinha excluído sem ele saber', async () => {
  const life = await twoSides();
  for (const id of ['velha', 'nova']) await life.phone.storage.saveCalendar({ id, name: id, color: '#00ff00', mode: 'silent', visible: true });
  await add(life.phone, 'Dentista', { calendarId: 'velha' });
  await add(life.phone, 'Academia');
  await life.pass(['life']);
  const was = await entry(life.server, 'Dentista');
  await life.server.storage.saveEntry({ ...was, calendarId: 'nova' }, was);
  await life.server.storage.deleteCalendar('velha');
  await life.server.storage.deleteEntry('academia');
  await life.phone.phone.takeBack();
  const kept = life.phone.rows();
  await life.reopen('phone');
  await life.talk();
  await life.talk();
  life.expectSame();
  expect(life.phone.rows()).toEqual(kept);
});

it('a recusa chega ao celular mesmo com a resposta perdida e o Life fechado, e não aparece depois de ele retomar tudo', async () => {
  const life = await twoSides();
  await add(life.phone, 'Dentista');
  await life.pass(['life']);
  const move = async (side: Side, startTime: string) => { const was = await entry(side, 'Dentista'); await side.storage.saveEntry({ ...was, startTime, endTime: '18:00' }, was); };
  await move(life.server, '14:00');
  await move(life.phone, '08:00');
  await life.talk(() => 'answer');
  expect(await refused(life.phone)).toEqual([]);
  await life.reopen('phone');
  await life.talk();
  life.expectSame();
  expect((await entry(life.phone, 'Dentista')).startTime).toBe('14:00');
  expect(await refused(life.phone)).toHaveLength(1);

  await move(life.server, '15:00');
  await move(life.phone, '09:00');
  const request = await life.phone.phone.readExchange(life.cursor, 60, false);
  await add(life.phone, 'No meio');
  expect(await life.phone.phone.takeAnswer(await life.server.server.answerExchange(request))).toMatchObject({ left: true });
  await life.phone.phone.takeBack();
  await life.talk();
  life.expectSame();
  expect((await entry(life.phone, 'Dentista')).startTime).toBe('09:00');
  expect(await refused(life.phone)).toHaveLength(1);
});

it('sem internet, uma mudança recusada não leva junto a que veio depois dela no mesmo compromisso', async () => {
  const life = await twoSides();
  await add(life.phone, 'Dentista');
  await life.pass(['life']);
  await life.server.storage.changeEntries(['dentista'], item => ({ ...item, title: 'Dentista (canal)' }));
  await life.phone.storage.changeEntries(['dentista'], item => ({ ...item, title: 'Dr. Exemplo' }));
  await life.phone.storage.changeEntries(['dentista'], item => ({ ...item, status: 'done', enabled: false }));
  await life.talk();
  life.expectSame();
  expect(await entry(life.phone, 'Dentista (canal)')).toMatchObject({ status: 'done', enabled: false });
  expect(await refused(life.phone)).toHaveLength(1);
});

it('quando uma de várias mudanças feitas juntas não entra, o aviso diz qual foi e quantas voltaram', async () => {
  const life = await twoSides();
  for (const title of ['Academia', 'Banco', 'Dentista']) await add(life.phone, title);
  await life.pass(['life']);
  await life.server.storage.changeEntries(['dentista'], item => ({ ...item, startTime: '15:00', endTime: '16:00' }));
  await life.phone.storage.changeEntries(['academia', 'banco', 'dentista'], item => ({ ...item, startTime: '12:00', endTime: '13:00' }));
  await life.talk();
  life.expectSame();
  expect(await refused(life.phone)).toEqual(['“Dentista” também mudou no computador, e ficou como está lá. As 3 mudanças feitas juntas voltaram ao que eram.']);
});

it('um dia marcado no computador não fica para trás quando a série muda de dia no celular: a mudança volta, com aviso', async () => {
  const life = await twoSides();
  await add(life.phone, 'Remédio', { frequency: 'weekly', weekdays: [1], until: '2035-05-20' });
  await life.pass(['life']);
  await life.server.storage.changeEntries(['remédio'], item => ({ ...item, completed: ['2035-03-12'], occurrenceStatuses: { '2035-03-12': 'done' } }));
  const series = await entry(life.phone, 'Remédio');
  const { recurringOccurrence, occurrenceDraft } = life.phone.recurring;
  const occurrence = recurringOccurrence(series, '2035-03-12')!;
  await life.phone.storage.changeRecurringEvent({ series, original: series, occurrence, scope: 'all', edited: { ...occurrenceDraft(series, occurrence), startDay: '2035-03-13', endDay: '2035-03-13' } });
  await life.talk();
  life.expectSame();
  expect(await entry(life.phone, 'Remédio')).toMatchObject({ startDay: day, occurrenceStatuses: { '2035-03-12': 'done' } });
  expect(await refused(life.phone)).toHaveLength(1);
});

it('o servidor guarda igual o que o celular manda, seja só um espelho ou o dono do Life', async () => {
  const [mirror, own] = [new DatabaseSync(':memory:', { enableForeignKeyConstraints: false }), new DatabaseSync(':memory:', { enableForeignKeyConstraints: false })];
  for (const db of [mirror, own]) await migrate(overDatabase(db));
  const both = async (...changes: MirrorBatch['changes']) => { for (const [table, key, row] of changes) { put(mirror, table, key, row); await putRow(overDatabase(own), table, key, row); } };
  const rows = (db: DatabaseSync) => Object.fromEntries(mirrorTables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY ${mirrored[table].join(', ')}`).all()]));
  /** A row of the table, with every column told by `mark`; a number that is part of the key is always the same. */
  const rowOf = (table: typeof mirrorTables[number], mark: number) => {
    const keys = mirrored[table] as readonly string[];
    const row = Object.fromEntries((mirror.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[]).map(({ name, type }) =>
      [name, type === 'INTEGER' ? keys.includes(name) ? 1 : mark : keys.includes(name) ? `${name}-1` : JSON.stringify({ mark })]));
    return [table, keys.map(name => row[name]), row] as MirrorBatch['changes'][number];
  };
  await both(...mirrorTables.map(table => rowOf(table, 1)));
  expect(Object.values(rows(own)).every(found => found.length === 1)).toBe(true);
  expect(rows(own)).toEqual(rows(mirror));
  await both(...mirrorTables.map(table => rowOf(table, 2)));
  expect(rows(own)).toEqual(rows(mirror));
  expect(JSON.stringify(rows(own))).not.toContain(':1}');
  // The same record under another name in Google, before the former one goes.
  const [, , named] = rowOf('google_creations', 2);
  await both(['google_creations', ['source_id-1', 'outro'], { ...named, remote_id: 'outro' }]);
  expect(rows(own).google_creations).toHaveLength(1);
  expect(rows(own)).toEqual(rows(mirror));
  await both(...mirrorTables.map(table => [table, rowOf(table, 2)[1], null] as MirrorBatch['changes'][number]));
  expect(rows(own)).toEqual(rows(mirror));
  expect(rows(own).entries).toEqual([]);
  for (const db of [mirror, own]) db.close();
});
