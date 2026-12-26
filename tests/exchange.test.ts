import { expect, it } from 'vitest';
import { type Side, twoSides } from './support/twoSides';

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
