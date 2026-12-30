import { expect, it } from 'vitest';
import type { Entry } from '../core/model';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { type Side, twoSides } from './support/twoSides';

const me = 'eu@exemplo.com';
const family = 'familia@group.calendar.google.com';
const both = () => new FakeGoogle({ id: me, summary: 'Eu', primary: true }, { id: family, summary: 'Família' });
const event = (id: string, day = '2035-03-05') => ({ id, summary: id, start: at(day, '10:00'), end: at(day, '11:00') });

const entries = async (side: Side) => side.storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await side.storage.loadOverview()).revision);
const entry = async (side: Side, title: string) => (await entries(side)).find(item => item.title === title)!;
const change = async (side: Side, title: string, fields: Partial<Entry>) => { const before = await entry(side, title); await side.storage.saveEntry({ ...before, ...fields }, before); };
const agenda = async (side: Side, source: string) => (await side.storage.loadOverview()).calendars.find(({ googleSource }) => googleSource === source)!;
const fresh = async (side: Side, title: string, source: string): Promise<Entry> =>
  ({ ...side.model.freshEntry(title, (await agenda(side, source)).id, '2035-03-06', 'event'), title, startTime: '10:00', endTime: '11:00', endDay: '2035-03-06', zone });
/** Who changed each agenda in Google since the last time it was asked. */
const writers = (google: FakeGoogle) => google.writes().splice(0).map(({ by, method, path }) => `${by} ${method} ${path.split('/')[2] === me ? 'eu' : 'família'}`);
const asked = (google: FakeGoogle) => { const made = writers(google); google.requests.length = 0; return made; };

it('cada agenda fala com o Google por um lado só, e o que o celular muda numa do servidor chega lá uma vez', async () => {
  const google = both();
  google.put(me, event('Meu'));
  google.put(family, event('Almoço'));
  const life = await twoSides(google);
  await life.pass([family]);
  life.expectSame();
  google.requests.length = 0;

  await change(life.phone, 'Almoço', { title: 'Almoço na sogra' });
  await change(life.phone, 'Meu', { title: 'Meu e só' });
  await life.phone.storage.queueGoogleCreation(await fresh(life.phone, 'Jantar', family));
  await life.phone.sync.syncGoogleCalendars();
  expect(asked(google).sort()).toEqual(['celular PATCH eu', 'servidor PATCH família', 'servidor POST família']);
  expect(google.shows(family, '2035-03-01', '2035-04-01')).toEqual(['2035-03-05 10:00 Almoço na sogra', '2035-03-06 10:00 Jantar']);
  await life.phone.sync.syncGoogleCalendars();
  life.expectSame();
  expect((await entries(life.phone)).map(({ title }) => title).sort()).toEqual(['Almoço na sogra', 'Jantar', 'Meu e só']);
  expect(await entry(life.phone, 'Jantar')).toMatchObject({ googleSource: family, googleCreated: true });
  expect(google.requests.filter(({ path }) => path.includes('/events')).map(({ by, path }) => `${by} ${path.split('/')[2]}`).filter((item, index, all) => all.indexOf(item) === index).sort())
    .toEqual([`celular ${me}`, `servidor ${family}`]);

  // An agenda that appears in Google later is of the side that has the ones still to come.
  google.put(family, event('Do Google'));
  await life.server.sync.syncGoogleCalendars();
  await life.talk();
  expect(await entry(life.phone, 'Do Google')).toBeTruthy();
  life.expectSame();
});

it('o que não pode esperar é feito pelo servidor na hora e, sem internet, não muda nada', async () => {
  const google = both();
  google.put(family, event('Festa'));
  google.put(family, { ...event('Treino'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] });
  const life = await twoSides(google);
  await life.pass([family]);
  life.offline = true;
  await expect(life.phone.events.removeGoogleEvent((await entry(life.phone, 'Festa')).id)).rejects.toThrow('Network');
  expect(await entry(life.phone, 'Festa')).toBeTruthy();
  life.offline = false;
  await life.phone.events.removeGoogleEvent((await entry(life.phone, 'Festa')).id);
  expect(google.event(family, 'Festa')?.status).toBe('cancelled');
  expect(await entry(life.phone, 'Festa')).toBeUndefined();

  // One day of a series, chosen on the phone by its moment.
  const series = await entry(life.phone, 'Treino');
  await life.phone.events.removeGoogleEvent(series.id, { series, original: series, occurrence: life.phone.recurring.recurringOccurrence(series, '2035-03-07'), scope: 'this' });
  expect(google.shows(family, '2035-03-01', '2035-04-01')).toEqual(['05', '06', '08', '09'].map(day => `2035-03-${day} 10:00 Treino`));
  life.expectSame();
});

it('não divide um compromisso entre os dois lados, mas muda vários de uma vez', async () => {
  const google = both();
  google.put(me, event('Meu'));
  google.put(family, event('Almoço'));
  const life = await twoSides(google);
  await life.pass([family]);
  await expect(life.phone.events.moveGoogleEventToAgenda((await entry(life.phone, 'Almoço')).id, (await agenda(life.phone, me)).id)).rejects.toThrow('de um lugar para outro');
  await expect(life.phone.events.moveGoogleEventToAgenda((await entry(life.phone, 'Meu')).id, (await agenda(life.phone, family)).id)).rejects.toThrow('de um lugar para outro');
  await life.phone.storage.saveEntry({ ...life.phone.model.freshEntry('só', null, '2035-03-06', 'event'), title: 'Só no Life' });
  await expect(life.phone.storage.queueGoogleCreation({ ...await entry(life.phone, 'Só no Life'), calendarId: (await agenda(life.phone, me)).id })).rejects.toThrow('de um lugar para outro');

  // Several at once, each on its side: what is of the phone stays here and the rest is asked.
  await life.phone.storage.changeEntries((await entries(life.phone)).map(({ id }) => id), item => ({ ...item, status: 'done' }));
  await life.talk();
  life.expectSame();
  expect((await entries(life.server)).map(({ title, status }) => `${title} ${status}`).sort()).toEqual(['Almoço done', 'Meu done', 'Só no Life done']);

  // With both on the server, it moves, and an account it uses does not leave from the phone.
  await life.pass([me]);
  await life.phone.events.moveGoogleEventToAgenda((await entry(life.phone, 'Almoço')).id, (await agenda(life.phone, me)).id);
  expect(google.shows(me, '2035-03-01', '2035-04-01').sort()).toEqual(['2035-03-05 10:00 Almoço', '2035-03-05 10:00 Meu']);
  await expect(life.phone.sync.disconnectGoogle(me)).rejects.toThrow('O servidor cuida de agendas desta conta');
  await life.phone.sync.syncGoogleCalendars();
  life.expectSame();
});

it('uma agenda que aparece ou some no Google com o celular não esbarra na parte do Life que já está no servidor', async () => {
  const google = both();
  google.put(family, event('Almoço'));
  const life = await twoSides(google);
  await life.pass(['life']);
  // Chosen on the computer while the phone still reads the agenda.
  await life.server.storage.saveCalendar({ ...await agenda(life.server, family), color: '#123456' });
  const made = await (await google.fetch('https://www.googleapis.com/calendar/v3/calendars', { method: 'POST', body: JSON.stringify({ summary: 'Nova' }), headers: { Authorization: `teste:${me}:celular` } })).json() as { id: string };
  google.put(made.id, event('Na nova'));
  await life.phone.sync.syncGoogleCalendars();
  await life.talk();
  life.expectSame();
  expect((await life.server.storage.loadOverview()).calendars.map(({ name, color }) => `${name} ${color}`)).toContain('Família #123456');
  expect(await entry(life.server, 'Na nova')).toBeTruthy();

  // Out of the account's list for long enough, it leaves the Life in both.
  await google.fetch(`https://www.googleapis.com/calendar/v3/calendars/${made.id}`, { method: 'DELETE', headers: { Authorization: `teste:${me}:celular` } });
  await life.phone.sync.syncGoogleCalendars();
  const source = (await life.phone.storage.listGoogleSources()).find(({ id }) => id === made.id)!;
  await life.phone.storage.retireGoogleSource(source);
  await life.talk();
  life.expectSame();
  expect(await entry(life.server, 'Na nova')).toBeUndefined();
  expect((await life.server.storage.loadOverview()).calendars.map(({ name }) => name)).not.toContain('Nova');
});

it('uma agenda que apareceu depois de todas passarem para o servidor também volta sozinha', async () => {
  const google = new FakeGoogle({ id: me, summary: 'Eu', primary: true });
  const life = await twoSides(google);
  await life.pass([me, '*']);
  const made = await (await google.fetch('https://www.googleapis.com/calendar/v3/calendars', { method: 'POST', body: JSON.stringify({ summary: 'Família' }), headers: { Authorization: `teste:${me}:servidor` } })).json() as { id: string };
  google.put(made.id, event('Almoço'));
  await life.server.sync.syncGoogleCalendars();
  await life.talk();
  await life.server.server.returnToPhone([made.id]);
  await life.talk();
  google.requests.length = 0;

  await change(life.phone, 'Almoço', { title: 'Almoço na sogra' });
  await life.phone.sync.syncGoogleCalendars();
  await life.server.sync.syncGoogleCalendars();
  expect(asked(google)).toEqual(['celular PATCH família']);
  await life.talk();
  life.expectSame();
  expect(await entry(life.server, 'Almoço na sogra')).toBeTruthy();
});

it('sem o servidor, o celular retoma tudo e só manda ao Google o que foi mudado nele', async () => {
  const google = both();
  for (const name of ['Almoço', 'Festa', 'Treino']) google.put(family, event(name));
  const life = await twoSides(google);
  await life.pass([family]);
  const online = google.fail('offline');
  await change(life.server, 'Almoço', { title: 'Almoço do computador' });
  await life.server.storage.queueGoogleCreation(await fresh(life.server, 'Novo do computador', family));
  await life.talk();
  await change(life.phone, 'Festa', { title: 'Festa do celular' });
  await life.phone.storage.queueGoogleCreation(await fresh(life.phone, 'Novo do celular', family));
  online();
  // The server is gone, and may have sent what it had. In Google, someone else changed one of them.
  google.put(family, { ...google.event(family, 'Almoço')!, summary: 'Almoço no Google' });
  google.requests.length = 0;
  expect(await life.phone.phone.takeBack()).toBe(2);
  expect((await life.phone.phone.readWaiting())).toMatchObject({ asked: 0, sides: expect.arrayContaining([expect.objectContaining({ part: family, side: 'phone' })]) });
  await life.phone.sync.syncGoogleCalendars();
  expect(asked(google).sort()).toEqual(['celular PATCH família', 'celular POST família']);
  expect(google.shows(family, '2035-03-01', '2035-04-01')).toEqual(['2035-03-05 10:00 Almoço no Google', '2035-03-05 10:00 Festa do celular', '2035-03-05 10:00 Treino', '2035-03-06 10:00 Novo do celular']);
  expect((await entries(life.phone)).map(({ title }) => title).sort()).toEqual(['Almoço no Google', 'Festa do celular', 'Novo do celular', 'Novo do computador', 'Treino']);
  // The one of the computer that never got to Google stays in the Life, to be sent again if it is wanted.
  expect((await entry(life.phone, 'Novo do computador')).googleSource).toBeUndefined();

  // The server comes back later: the phone is right, and is the only one that changes the agendas.
  await life.talk();
  life.expectSame();
  await life.server.sync.syncGoogleCalendars();
  expect(asked(google)).toEqual([]);
});

it('servidor de volta a uma cópia mais antiga não manda ao Google o que ela ainda esperava mandar', async () => {
  const google = both();
  for (const title of ['Almoço', 'Festa']) google.put(family, event(title));
  const life = await twoSides(google);
  await life.pass([family]);
  const online = google.fail('offline');
  await change(life.server, 'Almoço', { title: 'Antigo' });
  // A change of the notifications taken back: Google's wait to go and the ones only of the Life stay.
  await change(life.server, 'Festa', { mode: 'notification', offsets: [10], googleReminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } });
  online();
  // Of what came after it, only what the phone was told is known.
  await life.server.server.beServer(1_000_000);
  google.requests.length = 0;
  await life.server.sync.syncGoogleCalendars();
  expect(asked(google)).toEqual([]);
  expect((await entries(life.server)).map(({ title, offsets, googlePush }) => [title, offsets, googlePush])).toEqual([['Almoço', [], undefined], ['Festa', [10], undefined]]);
});

it('evento a caminho de outra agenda não se separa das escolhas dele quando só uma das duas volta para o celular', async () => {
  const google = both();
  google.put(family, event('Remédio'));
  const life = await twoSides(google);
  await life.pass([me, family]);
  await change(life.phone, 'Remédio', { status: 'done', mode: 'alarm', googleAlertOverride: true, offsets: [15] });
  await life.talk();
  let gone = false;
  const lost = google.fail('lost', ({ path }) => { const move = path.endsWith('/move'); gone ||= move; return move; });
  const offline = google.fail('offline', ({ path }) => gone && !path.endsWith('/move'));
  await life.phone.events.moveGoogleEventToAgenda((await entry(life.phone, 'Remédio')).id, (await agenda(life.server, me)).id).catch(() => undefined);
  await expect(life.server.server.returnToPhone([family])).rejects.toThrow('mudando de uma agenda para outra');
  lost();
  offline();
  await life.server.sync.syncGoogleCalendars();
  await life.server.server.returnToPhone([family]);
  await life.talk();
  expect(await entries(life.phone)).toMatchObject([{ title: 'Remédio', status: 'done', mode: 'alarm', offsets: [15], googleSource: me }]);
  life.expectSame();
});

it('decoração excluída no Google é perguntada também com as agendas divididas, mas não a que foi para a agenda do outro lado', async () => {
  const google = both();
  const decoration = (code: string) => ({ ...event(code.toLowerCase()), summary: code, description: `Decoração de R$100\nDecoração do Código Airbnb: ${code}` });
  for (const code of ['HMFORA', 'HMMUDOU']) google.put(family, decoration(code));
  const life = await twoSides(google);
  await life.pass([family]);
  for (const id of ['hmfora', 'hmmudou']) google.put(family, { id, status: 'cancelled' });
  // The phone has not read its own agenda since.
  google.put(me, decoration('HMMUDOU'));
  await life.server.sync.syncGoogleCalendars();
  await life.talk();
  for (const side of [life.server, life.phone]) expect((await side.storage.loadDecorationRemovals()).map(({ code }) => code)).toEqual(['HMFORA']);
});
