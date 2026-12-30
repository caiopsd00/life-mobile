import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { sendingLabel } from '../src/agenda/agendaView';
import { withoutEdit } from '../core/googleCalendar/update';
import type { Entry } from '../core/model';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { endsWith, guests, life, me, phone, sent, series, single, written } from './support/googleLife';

/** From what is done on a screen of the Life to what Google Agenda shows, and back, with the real storage and sync. */

it('o compromisso Finalizado que passa a se repetir no Google continua finalizado só no dia dele', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Plantão'));
  const app = await life(google);
  const plantao = await app.find('Plantão');
  await app.screen.save({ ...plantao, status: 'done' }, plantao);
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=3', 'Plantão'));
  await app.sync.syncGoogleCalendars();
  const items = app.model.occurrences(await app.find('Plantão'), DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-04-01', { zone }));
  expect(items.map(item => [item.day, app.model.isFinished(item)])).toEqual([['2035-03-05', true], ['2035-03-06', false], ['2035-03-07', false]]);
});

it('recusa mudar de dia a série com uma repetição que não diz para onde iria', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-01', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1'));
  const app = await life(google);
  await expect(app.drag(await app.find('Treino'), '2035-04-02', 1, 'all')).rejects.toThrow('Escolha também a nova repetição');
  await app.settled();
  expect(google.writes()).toEqual([]);
});

it('não divide nem encerra a série de outra pessoa, mesmo quando ela deixa os convidados modificarem', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), guestsCanModify: true, organizer: { email: 'colega@exemplo.com' },
    attendees: [{ email: 'colega@exemplo.com', organizer: true, responseStatus: 'accepted' }, { email: me, self: true, responseStatus: 'accepted' }] });
  const app = await life(google);
  await expect(app.drag(await app.find('Treino'), '2035-03-12', 1, 'following')).rejects.toThrow('Só quem organiza esta série');
  await expect(app.change(await app.find('Treino'), '2035-03-12', 'following')).rejects.toThrow('Só quem organiza esta série');
  await app.drag(await app.find('Treino'), '2035-03-12', 1, 'this');
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const expected = ['2035-03-05 10:00 Treino', '2035-03-13 10:00 Treino', '2035-03-19 10:00 Treino'];
  expect(google.shows(me, '2035-03-01', '2035-03-20')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(expected);
});

it('não deixa um evento recusado segurar os outros, e avisa na conta enquanto ele esperar por ele', async () => {
  const google = new FakeGoogle({ id: me });
  for (const title of ['Um', 'Dois', 'Três']) google.put(me, single('2035-03-05', title));
  const app = await life(google);
  const account = async () => (await app.storage.listGoogleAccounts())[0];
  const online = google.fail('offline', item => item.method === 'PATCH');
  for (const title of ['Um', 'Dois', 'Três']) { const entry = await app.find(title); await app.screen.save({ ...entry, title: `${title} novo` }, entry); }
  await app.settled();
  online();
  const first = (item: { method: string; path: string }) => item.method === 'PATCH' && item.path.endsWith('/um');
  const refused = google.fail({ status: 403, reason: 'forbidden' }, first);
  await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-03-31').map(line => line.slice(17)).sort()).toEqual(['Dois novo', 'Três novo', 'Um']);
  expect((await account()).problem).toContain('Confira a permissão');
  refused();

  // Google does not take it as it is: only the user can solve it, and the agendas keep arriving meanwhile.
  google.fail({ status: 400, reason: 'invalid' }, first);
  await app.sync.syncGoogleCalendars();
  const { syncedAt } = await account();
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.sync.syncGoogleCalendars();
  expect(google.writes().filter(first)).toHaveLength(3);
  expect(await account()).toMatchObject({ problem: 'Há uma alteração do Life que o Google não aceitou.', syncedAt: expect.any(Number) });
  expect((await account()).syncedAt).toBeGreaterThan(syncedAt!);
  await app.screen.cancelPublish((await app.find('Um novo')).id);
  await app.sync.syncGoogleCalendars();
  expect((await account()).problem).toBeNull();
});

it('manda de uma vez o que é salvo em seguida', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const before = google.requests.length;
  for (let day = 1; day <= 8; day++) {
    const entry = { ...app.model.freshEntry(`novo-${day}`, app.calendars[0].id, `2035-03-0${day}`), title: `Estadia ${day}` };
    await app.screen.publish(entry, false);
  }
  await app.settled();
  expect(google.shows(me, '2035-03-01', '2035-03-31')).toHaveLength(8);
  expect(google.requests.slice(before).filter(item => item.path === '/users/me/calendarList').length).toBeLessThanOrEqual(2);
});

it('leva ao Google o que mudou enquanto o evento novo ainda ia para lá', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const publish = async (title: string, edit?: Partial<Entry>) => {
    await app.screen.publish({ ...app.model.freshEntry(title, app.calendars[0].id, '2035-03-05'), title, startTime: '09:00', endTime: '10:00', ...edit }, false);
    await app.settled();
  };
  const later = { startTime: '15:00', endTime: '16:00' };
  const correct = async (title: string) => { const entry = await app.find(title); await app.screen.save({ ...entry, ...later }, entry); };
  // Google has it at 9, but the answer got lost.
  google.fail('lost', sent('POST'), 1);
  await publish('Dentista');
  await correct('Dentista');
  await app.settled();
  // Changed while the request was on its way.
  google.fail(() => correct('Banco'), sent('POST'), 1);
  await publish('Banco');
  // Stopped after a lost answer, then sent again with another time.
  google.fail('lost', sent('POST'), 1);
  await publish('Mercado');
  await app.screen.cancelPublish((await app.find('Mercado')).id);
  await publish('Mercado', later);
  // Refused by Google: corrected, it goes at once.
  google.fail({ status: 400, reason: 'invalid' }, sent('POST'), 1);
  await publish('Feira');
  await correct('Feira');
  await app.settled();
  const expected = ['Banco', 'Dentista', 'Feira', 'Mercado'].map(title => `2035-03-05 15:00 ${title}`);
  expect(google.shows(me, '2035-03-01', '2035-03-31').sort()).toEqual(expected);
  await app.sync.syncGoogleCalendars();
  expect((await app.shows('2035-03-01', '2035-03-31')).sort()).toEqual(expected);
});

it('aceita o que mudou no Google no que não está esperando envio: o horário, o despertador e os convidados', async () => {
  const google = new FakeGoogle({ id: me });
  const invited = (...people: [string, string][]) => [guests[0], ...people.map(([name, responseStatus]) => ({ email: `${name}@exemplo.com`, responseStatus }))];
  const meeting = { ...single('2035-03-05', 'Consulta'), attendees: invited(['ana', 'needsAction']) };
  google.put(me, meeting);
  const app = await life(google);
  const edit = async (change: (entry: Entry) => Partial<Entry>) => {
    const entry = await app.find('Consulta');
    await app.screen.save({ ...entry, ...change(entry) }, entry);
    await app.settled();
  };
  await edit(entry => ({ ...app.model.changeEntryAlert(entry, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }));
  const online = google.fail({ status: 400, reason: 'invalid' }, sent('PATCH'));
  await edit(() => ({ description: 'Levar exames', googleGuests: 'ana@exemplo.com, bia@exemplo.com', googleNotify: true }));
  google.put(me, { ...meeting, start: at('2035-03-05', '08:00'), end: at('2035-03-05', '09:00'), attendees: invited(['ana', 'accepted'], ['colega', 'accepted']) });
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-05 08:00 Consulta']);
  expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-05 07:30']);
  online();
  // Sent again after "don't send": the last choice counts for all that waited.
  await edit(() => ({ location: 'Sala 2', googleNotify: false }));
  await app.sync.syncGoogleCalendars();
  expect(google.event(me, 'consulta')).toMatchObject({ description: 'Levar exames', location: 'Sala 2', start: at('2035-03-05', '08:00'),
    attendees: [...invited(['ana', 'accepted'], ['colega', 'accepted']), { email: 'bia@exemplo.com' }] });
  expect(google.emails).toEqual([]);
});

it('muda a série de agenda com o despertador de cada ocorrência, mesmo se a resposta do Google se perder', async () => {
  const other = 'outra@exemplo.com';
  for (const answer of ['lost', 'silence', 'offline'] as const) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
    const app = await life(google);
    const beach = await app.find('Praia');
    await app.screen.save({ ...app.model.changeEntryAlert(beach, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, beach);
    const moving = (item: { path: string }) => item.path.endsWith('/move');
    google.fail(answer === 'offline' ? 'offline' : 'lost', moving, 1);
    // Without an answer to the check either, only the next sync can tell where the series is.
    const online = answer === 'lost' ? () => undefined : google.fail('offline', item => item.method === 'GET');
    const agenda = (id: string) => app.calendars.find(item => item.googleSource === id)!.id;
    const move = app.screen.moveCalendar((await app.find('Treino')).id, agenda(other));
    if (answer === 'lost') await move;
    else await expect(move).rejects.toThrow('O Life confere na próxima sincronização');
    await app.settled();
    online();
    for (let time = 0; time < 2; time++) {
      await app.sync.syncGoogleCalendars();
      const home = answer === 'offline' ? me : other;
      expect((await app.entries()).map(entry => [entry.title, entry.calendarId, entry.googlePush])).toEqual([['Treino', agenda(home), undefined], ['Praia', agenda(home), undefined]]);
      expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-12 09:30']);
      google.expireCursors();
    }
  }
});

it('muda juntos a agenda e o título de uma série que não mudou desde a primeira leitura, aberta nela ou numa ocorrência à parte', async () => {
  const other = 'outra@exemplo.com';
  const { afterMove } = await import('../core/editor/decisions');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  for (const opened of ['Treino', 'Praia']) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === other)!.id;
    const [before, original] = [await app.find('Treino'), await app.find(opened)];
    const occurrence = opened === 'Treino' ? recurringOccurrence(original, '2035-03-19') : undefined;
    const edited = { ...occurrenceDraft(original, occurrence, occurrence ? undefined : before), calendarId: agenda, title: 'Natação' };
    const moved = await app.screen.moveCalendar(before.id, agenda, false, original.recurrenceId);
    await app.screen.changeSeries(afterMove({ series: before, original, occurrence, scope: 'all', keepImportedRepeat: true, edited }, moved));
    await app.settled();
    google.expireCursors();
    await app.sync.syncGoogleCalendars();
    expect(google.event(other, 'treino')!.summary, opened).toBe('Natação');
    // Its notifications keep following Google, as before the move.
    expect(await app.find('Natação')).toMatchObject({ calendarId: agenda, googleAlertOverride: false });
    expect((await app.entries()).filter(entry => entry.googlePush)).toEqual([]);
  }
});

it('desfaz a mudança inteira: já enviada, com o envio no ar ou ainda sem internet', async () => {
  const other = 'outra@exemplo.com';
  const boss = { email: 'chefe@exemplo.com', organizer: true };
  const changes: Record<string, (entry: Entry, agenda: string) => Partial<Entry>> = {
    Reunião: () => ({ title: 'Outra', startTime: '15:00', endTime: '16:00', googleColorChoice: '11', googleGuests: 'colega@exemplo.com, nova@exemplo.com', optionalGuests: ['colega@exemplo.com'],
      guestPermissions: { modify: true, invite: true, seeList: true }, emailReminders: [60], includeInTimeline: false, googleNotify: true }),
    Convite: () => ({ googleResponse: { status: 'declined', email: me } }),
    Aula: () => ({ frequency: 'weekly', weekdays: [4] }),
    Almoço: () => ({ googleGuests: 'colega@exemplo.com' }),
    Viagem: (_entry, agenda) => ({ calendarId: agenda, location: 'Aeroporto' }),
  };
  for (const undone of ['sent', 'flying', 'offline'] as const) {
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, { ...single('2035-03-06', 'Reunião'), colorId: '7', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }, attendees: guests });
    google.put(me, { ...single('2035-03-07', 'Convite'), organizer: boss, attendees: [boss, { email: me, self: true, responseStatus: 'needsAction' }] });
    google.put(me, single('2035-03-08', 'Aula'));
    google.put(me, { ...single('2035-03-10', 'Almoço'), attendees: [...guests, { email: 'bia@exemplo.com', optional: true }] });
    google.put(me, single('2035-03-09', 'Viagem'));
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === other)!.id;
    for (const [title, change] of Object.entries(changes)) {
      const id = title.toLowerCase();
      const [there, before] = [google.event(me, id)!, await app.find(title)];
      const edited = { ...before, ...change(before, agenda) };
      const undo = () => app.screen.undoEdit(before, edited);
      if (edited.calendarId !== before.calendarId) {
        // Without internet the agenda does not change, so there is nothing to undo; on its way, the undo waits for it.
        if (undone !== 'sent') continue;
        await app.screen.moveCalendar(before.id, edited.calendarId!, true);
        edited.googleSource = other;
      }
      const online = undone === 'offline' ? google.fail('offline', written) : undone === 'flying' ? google.fail(undo, sent('PATCH'), 1) : () => undefined;
      await app.screen.save(edited, before);
      await app.settled();
      if (undone !== 'flying') await undo();
      await app.settled();
      online();
      for (let time = 0; time < 2; time++) await app.sync.syncGoogleCalendars();
      const { etag: _etag, organizer: _organizer, ...back } = there;
      expect(google.event(me, id), `${title}, ${undone}`).toMatchObject(back);
      expect(google.event(me, id)!.recurrence ?? []).toEqual([]);
      // Notifications that follow Google: said so, or not said, is the same. One that changed agenda is found as one of the Life.
      const { googleDetails, ...own } = { googleAlertOverride: false, googleCreated: true, ...await app.find(title) };
      const { googleDetails: details, ...record } = { googleAlertOverride: false, googleCreated: true, ...before };
      expect(own, `${title}, ${undone}`).toEqual(record);
      expect([googleDetails!.colorId, googleDetails!.reminders, googleDetails!.usesDefaultReminders]).toEqual([details!.colorId, details!.reminders, details!.usesDefaultReminders]);
    }
    // Whoever heard of the change hears that it was taken back.
    expect(google.emails.filter(line => line.includes('nova@'))).toEqual(undone === 'offline' ? [] : ['alteração nova@exemplo.com: Outra']);
  }
});

it('desfazer uma mudança de aviso devolve ao Google só os dele, e ao Life também os que são só do Life', async () => {
  const changes: Record<string, Partial<Entry>> = { Aviso: { offsets: [45] }, Email: { emailReminders: [60] }, Enviado: { googleAlertOverride: false }, Título: { title: 'Outro' } };
  const [listed, followed] = [{ useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }, { useDefault: true }];
  for (const [undone, own] of [['sent', listed], ['flying', listed], ['offline', listed], ['taken back', listed], ['sent', followed]] as const) {
    const google = new FakeGoogle({ id: me, defaultReminders: [{ method: 'popup', minutes: 15 }] });
    const app = await life(google);
    // Only the ones that arrive after the first reading take the defaults of the Life.
    for (const title of Object.keys(changes)) google.put(me, { ...single('2035-03-06', title), reminders: own });
    await app.sync.syncGoogleCalendars();
    for (const [title, change] of Object.entries(changes)) {
      const what = `${title}, ${undone}, ${own.useDefault}`;
      const [before, there] = [await app.find(title), google.event(me, title.toLowerCase())!];
      expect(before).toMatchObject({ offsets: [0, 15], googleAlertOverride: true });
      const edited = { ...before, ...change };
      const undo = () => app.screen.undoEdit(before, edited);
      const online = undone === 'flying' ? google.fail(undo, sent('PATCH'), 1) : undone === 'sent' ? () => undefined : google.fail('offline');
      await app.screen.save(edited, before);
      await app.settled();
      if (undone === 'sent') expect(google.event(me, before.googleEventId!), what).not.toEqual(there);
      const tried = google.writes().length;
      if (undone !== 'flying') await undo();
      if (undone === 'taken back' && (await app.find(title)).googlePush) await app.screen.cancelPublish(before.id);
      await app.settled();
      online();
      await app.sync.syncGoogleCalendars();
      const { etag: _etag, ...back } = google.event(me, before.googleEventId!)!;
      const { etag: _was, ...was } = there;
      expect(back, what).toEqual(was);
      const { googleDetails, googlePush, ...record }: Entry = await app.find(title);
      // The time of day of the notifications only counts in an event of the whole day.
      expect([record, googlePush], what).toEqual([{ ...before, googleDetails: undefined, notificationTime: record.notificationTime }, undefined]);
      expect([googleDetails!.reminders, googleDetails!.usesDefaultReminders], what).toEqual([before.googleDetails!.reminders, own.useDefault]);
      // Only what changed goes back.
      if (undone === 'sent') expect(google.writes().slice(tried).map(item => Object.keys(item.body!)), what).toEqual([[title === 'Título' ? 'summary' : 'reminders']]);
    }
  }
});

it('desfazer não passa por cima do aviso que mudou no Google, e cancelado antes de sair mostra o que o Google tem', async () => {
  const popup = (minutes: number) => ({ method: 'popup', minutes });
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const own = (title: string, ...overrides: { method: string; minutes: number }[]) => ({ ...single('2035-03-06', title), reminders: { useDefault: false, overrides } });
  // Only the ones that arrive after the first reading take the defaults of the Life.
  for (const title of ['Email', 'Aviso']) google.put(me, own(title, popup(15)));
  await app.sync.syncGoogleCalendars();
  const change = async (title: string, edit: Partial<Entry>) => {
    const before = await app.find(title);
    expect(before).toMatchObject({ offsets: [0, 15], googleAlertOverride: true });
    const edited = { ...before, ...edit };
    await app.screen.save(edited, before);
    await app.settled();
    return () => app.screen.undoEdit(before, edited);
  };
  const undoEmail = await change('Email', { emailReminders: [60] });
  google.put(me, own('Email', popup(30), { method: 'email', minutes: 60 }));
  await app.sync.syncGoogleCalendars();
  await undoEmail();
  const undoNotice = await change('Aviso', { offsets: [45] });
  const online = google.fail('offline');
  await undoNotice();
  await app.settled();
  await app.screen.cancelPublish((await app.find('Aviso')).id);
  online();
  await app.sync.syncGoogleCalendars();
  for (const [title, minutes] of [['Email', 30], ['Aviso', 45]] as const) {
    const { offsets, googleAlertOverride, googlePush } = await app.find(title);
    expect([offsets, googleAlertOverride, googlePush, google.event(me, title.toLowerCase())!.reminders?.overrides], title).toEqual([[minutes], false, undefined, [popup(minutes)]]);
  }
  // On its way to Google, an all-day event still has the notifications from before, counted from another time of day.
  const allDay = { ...await app.find('Aviso'), allDay: true, offsets: [1440], notificationTime: undefined, googleAlertOverride: true };
  const edited = { ...allDay, emailReminders: [60] };
  expect(withoutEdit({ ...edited, googleAlertOverride: false }, allDay, edited).googleReminders).toBeDefined();
});

it('desfazer antes do envio mantém os avisos e a cor que são só do Life; os mudados voltam a ser os do Google', async () => {
  const fromGoogle = { offsets: [15], googleAlertOverride: false };
  const mine = { offsets: [0, 15], googleAlertOverride: true, color: '#123456' };
  const cases: [Partial<Entry>, Partial<Entry>][] = [[{ title: 'Outra' }, mine], [{ offsets: [45] }, { ...mine, ...fromGoogle }], [{ googleColorChoice: '11' }, { ...mine, color: '' }]];
  for (const [change, expected] of cases) {
    const google = new FakeGoogle({ id: me });
    const app = await life(google);
    // Only one that arrives after the first reading takes the defaults of the Life.
    google.put(me, { ...single('2035-03-06', 'Reunião'), colorId: '9', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } });
    await app.sync.syncGoogleCalendars();
    await app.screen.save({ ...await app.find('Reunião'), color: '#123456' }, await app.find('Reunião'));
    const [before, there] = [await app.find('Reunião'), google.event(me, 'reunião')];
    expect(before).toMatchObject(mine);
    const online = google.fail('offline');
    await app.screen.save({ ...before, ...change }, before);
    await app.settled();
    expect((await app.find(change.title ?? 'Reunião')).googlePush).toBeDefined();
    await app.screen.cancelPublish(before.id);
    online();
    await app.sync.syncGoogleCalendars();
    const { colorId, reminders, usesDefaultReminders } = before.googleDetails!;
    expect(await app.find('Reunião'), JSON.stringify(change)).toMatchObject({ title: before.title, ...expected, googleDetails: { colorId, reminders, usesDefaultReminders } });
    expect((await app.find('Reunião')).googlePush).toBeUndefined();
    expect(google.event(me, 'reunião')).toEqual(there);
  }
});

it('muda ou exclui pelo Assistente só um dia da série do Google, depois de aprovado, e nada muda sem internet', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), attendees: guests });
  const app = await life(google);
  const { approveAction } = await import('../core/assistant/approveAction');
  const { previewEdit } = await import('../core/assistant/actions');
  const { googleOccurrenceBlock, guestsToAsk } = await import('../core/assistant/googleRules');
  const scope = { profile: 'google:teste', account: 'conta' };
  const calendar = app.calendars.find(item => item.googleSource === me)!;
  const propose = async (operation: 'edit' | 'delete', targetDay: string, changes?: Record<string, unknown>, notify?: boolean) => {
    const { pending } = await app.storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
    const action = { kind: 'event' as const, operation, selector: { targetTitle: 'Treino', targetDay }, ...(changes ? { changes } : {}), scope: 'this' as const };
    await app.storage.updateChatReply(scope, { ...pending, status: 'complete', text: '', action: { ...action, state: 'pending' } });
    const [target] = (await app.storage.loadAssistantTargets(action)).items;
    const parent = target!.entry.icalParentId ? await app.storage.loadAssistantParent(target!.entry.icalParentId) : undefined;
    const approval = { targetId: target!.entry.id, targetRevision: target!.revision, parentRevision: parent?.revision, scope: 'this' as const,
      occurrenceDay: target!.occurrenceDay, occurrenceKey: target!.occurrenceKey, notify };
    const draft = operation === 'edit' ? { ...previewEdit(action, target!.entry, parent?.entry, approval, DateTime.local(), calendar), calendarId: target!.entry.calendarId } : undefined;
    const block = googleOccurrenceBlock({ target: target!.entry, series: parent?.entry ?? target!.entry, calendar, scope: 'this', changes, detail: target!.detail, draft });
    return { block, asked: guestsToAsk(target!.detail, calendar, draft), message: pending.id,
      approve: () => approveAction(scope, pending.id, { ...approval, ...(draft ? { editSnapshot: JSON.stringify(draft) } : {}) }) };
  };

  const later = await propose('edit', '2035-03-12', { startTime: '15:00' }, true);
  expect(later).toMatchObject({ block: undefined, asked: ['colega@exemplo.com'] });
  expect(await later.approve()).toMatchObject({ action: { state: 'confirmed', result: { message: expect.stringMatching(/fila de envio ao Google Agenda. Só este evento/) } } });
  await app.sync.sendQueuedGoogleCreation();
  expect(google.emails).toEqual(['alteração colega@exemplo.com: Treino']);
  // The day already kept apart changes again, on its own.
  await (await propose('edit', '2035-03-12', { title: 'Treino leve' })).approve();
  await app.sync.sendQueuedGoogleCreation();

  // Without internet nothing changes and the card goes on waiting.
  const gone = await propose('delete', '2035-03-19');
  const offline = vi.fn(async () => { throw new TypeError('Network request failed'); });
  vi.stubGlobal('fetch', offline);
  await expect(gone.approve()).rejects.toThrow(/Confira a internet/);
  expect(offline).toHaveBeenCalled();
  expect(await app.shows('2035-03-19', '2035-03-20')).toEqual(['2035-03-19 10:00 Treino']);
  vi.stubGlobal('fetch', google.fetch);
  expect(await gone.approve()).toMatchObject({ action: { state: 'confirmed', result: { message: 'Compromisso excluído do Life e do Google Agenda. Só este evento.' } } });

  const left = ['2035-03-05 10:00 Treino', '2035-03-12 15:00 Treino leve', '2035-03-26 10:00 Treino'];
  expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(left);
  expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(left);
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(left);

  // The status of one day stays in the Life: nobody is asked about e-mails, Google hears nothing and "Desfazer" takes it back.
  const done = await propose('edit', '2035-03-26', { status: 'done' });
  expect(done).toMatchObject({ block: undefined, asked: [] });
  expect(await done.approve()).toMatchObject({ action: { state: 'confirmed', undo: [{}], result: { message: 'Compromisso atualizado no Life. Só este evento.' } } });
  expect(Object.values((await app.find('Treino')).occurrenceStatuses ?? {})).toEqual(['done']);
  expect(await app.storage.listGooglePushJobs(me)).toEqual([]);
  expect(await app.storage.undoApproval(scope, done.message)).toMatchObject({ action: { state: 'undone' } });
  expect((await app.find('Treino')).occurrenceStatuses).toBeUndefined();
  // A day already marked and then kept apart takes the new status, and not the one it had.
  await (await propose('edit', '2035-04-02', { status: 'inProgress' })).approve();
  await (await propose('edit', '2035-04-02', { status: 'done', title: 'Treino final' })).approve();
  expect((await app.find('Treino final')).status).toBe('done');
  await app.sync.sendQueuedGoogleCreation();
  expect((await propose('edit', '2035-04-02', { status: 'pending' })).asked).toEqual([]);
  // A day kept apart also leaves alone.
  await (await propose('delete', '2035-04-02')).approve();
  expect(google.shows(me, '2035-03-26', '2035-04-10')).toEqual(['2035-03-26 10:00 Treino', '2035-04-09 10:00 Treino']);
  expect(await app.shows('2035-03-26', '2035-04-10')).toEqual(['2035-03-26 10:00 Treino', '2035-04-09 10:00 Treino']);

  // What is not of one day, or not of Google, is said before the approval, and refused if it came anyway.
  const alarm = await propose('edit', '2035-03-26', { wake: true });
  expect(alarm.block).toMatch(/fica só no Life e vale para a série toda/);
  await expect(alarm.approve()).rejects.toThrow(/preferências do Life valem para todos/);
  const repeat = await propose('edit', '2035-03-26', { frequency: 'daily' });
  expect(repeat.block).toMatch(/Num dia de uma série do Google/);
  await expect(repeat.approve()).rejects.toThrow(/Num dia de uma série do Google/);
});

it('desfaz do que o Assistente aprovou só o que ficou no Life, e diz o que já foi ao Google', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Consulta'));
  google.put(me, single('2035-03-06', 'Prova'));
  const app = await life(google);
  const { prepareBatch } = await import('../core/assistant/batch');
  const { undoReach } = await import('../core/assistant/undo');
  const { creationDefaults } = await import('../core/settings/creationDefaults');
  const scope = { profile: 'google:teste', account: 'conta' };
  const [consulta, prova] = [await app.find('Consulta'), await app.find('Prova')];
  const items = prepareBatch('update_events', { items: [{ id: consulta.id, status: 'done', alarms: [{ offset: 15 }] }, { id: prova.id, title: 'Prova final' }] }, {
    now: DateTime.local(), calendars: app.calendars, defaults: creationDefaults(), newId: () => 'sino', records: await app.storage.loadAssistantRecords([consulta.id, prova.id]) });
  const { pending } = await app.storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
  await app.storage.updateChatReply(scope, { ...pending, status: 'complete', batch: { state: 'pending', items } });
  const approved = await app.storage.resolveAssistantBatch(scope, pending.id, [0, 1]);
  expect(undoReach(approved as { batch: { state: 'confirmed'; items: typeof items } })).toEqual({ back: 1, text: 'Desfazer traz de volta 1 item. 1 item já foi ao Google Agenda e não volta.' });
  await app.sync.sendQueuedGoogleCreation();
  // Another change of Google in between stays; only what the approval changed in the Life goes back.
  google.put(me, { ...single('2035-03-05', 'Consulta'), location: 'Sala 9' });
  await app.sync.syncGoogleCalendars();
  expect(await app.storage.undoApproval(scope, pending.id)).toMatchObject({ batch: { result: expect.stringMatching(/^Desfeito.*1 item já foi ao Google Agenda e não volta\.$/) } });
  const back = await app.find('Consulta');
  expect(back).toMatchObject({ location: 'Sala 9', mode: consulta.mode });
  expect([back.status, back.alarms]).toEqual([consulta.status, consulta.alarms]);
  expect(await app.find('Prova final')).toBeDefined();
});

it('salva o que mudou no compromisso aberto sem desfazer o que mudou no Google', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Consulta'));
  const app = await life(google);
  const opened = await app.find('Consulta');
  await google.fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(me)}/events/consulta`,
    { method: 'PATCH', body: JSON.stringify({ location: 'Sala 2', start: at('2035-03-06', '15:00'), end: at('2035-03-06', '16:00') }) });
  await app.sync.syncGoogleCalendars();
  await app.screen.save({ ...opened, title: 'Consulta médica' }, opened);
  await endsWith(app, google, ['2035-03-06 15:00 Consulta médica']);
  expect((await app.find('Consulta médica')).location).toBe('Sala 2');
});

it('volta a ler o Google assim que ele aceita a conta de novo, sem repetir o acesso que ele cancelou antes da hora', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  google.put(me, single('2035-03-06', 'Consulta'));
  const problem = async () => (await app.storage.listGoogleAccounts())[0]!.problem;
  google.fail({ status: 401, reason: 'authError' }, () => phone.tokens === 1);
  await app.sync.syncGoogleCalendars();
  expect(await problem()).toBe('Autorize novamente esta conta do Google no Life.');
  await app.sync.syncGoogleCalendars();
  expect(await problem()).toBeNull();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-06 10:00 Consulta']);
});

it('só tira do celular a agenda que sumiu da lista do Google por mais de uma hora, e nunca por um "não existe" passageiro', async () => {
  const team = 'equipe@exemplo.com';
  const google = new FakeGoogle({ id: me }, { id: team });
  google.put(team, single('2035-03-06', 'Plantão'));
  const app = await life(google);
  const shift = await app.find('Plantão');
  await app.screen.save({ ...app.model.changeEntryAlert(shift, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })], status: 'done' }, shift);
  await app.settled();
  const kept = await app.find('Plantão');
  const syncAt = async (minutes: number) => {
    vi.setSystemTime(new Date(+start + minutes * 60_000));
    await app.sync.syncGoogleCalendars();
    return app.find('Plantão');
  };
  const start = new Date();
  vi.useFakeTimers({ toFake: ['Date'] });
  const found = google.fail({ status: 404, reason: 'notFound' }, item => item.path === `/calendars/${team}/events`);
  for (const minutes of [0, 2, 90]) expect(await syncAt(minutes)).toEqual(kept);
  found();
  const listed = (yes: boolean) => { google.calendar(team).accounts = yes ? undefined : []; };
  listed(false);
  for (const minutes of [100, 102]) expect(await syncAt(minutes)).toEqual(kept);
  // Back in the list, what was missing before no longer counts.
  listed(true);
  await syncAt(104);
  listed(false);
  for (const minutes of [170, 229]) expect(await syncAt(minutes)).toEqual(kept);
  expect(await syncAt(231)).toBeUndefined();
  expect((await app.storage.loadOverview()).calendars.map(item => item.googleSource)).toEqual([me]);
});

it('espera a agenda de destino voltar para a lista do Google antes de decidir onde ficou o evento que mudava para ela', async () => {
  const team = 'equipe@exemplo.com';
  const google = new FakeGoogle({ id: me }, { id: team });
  google.put(me, single('2035-03-06', 'Plantão'));
  const app = await life(google);
  const shift = await app.find('Plantão');
  await app.screen.save({ ...app.model.changeEntryAlert(shift, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, shift);
  await app.settled();
  // It moved, but neither the answer nor the check after it reached the phone.
  const online = google.fail('lost', item => item.path.includes('/events/plantão'));
  await expect(app.screen.moveCalendar(shift.id, app.calendars.find(item => item.googleSource === team)!.id)).rejects.toThrow('não confirmou');
  google.calendar(team).accounts = [];
  await app.settled();
  online();
  google.calendar(team).accounts = undefined;
  await app.sync.syncGoogleCalendars();
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(['2035-03-06 10:00 Plantão']);
  expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-06 09:30']);
});

it('diz na Agenda o que ainda não chegou ao Google, também de uma mudança ou de um fim de série, e o que ele recusou', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  google.put(me, { ...single('2035-03-19', 'Praia'), id: 'treino_20350319T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-19', '10:00') });
  google.put(me, series('2035-03-06', 'FREQ=WEEKLY;BYDAY=TU', 'Aula'));
  google.put(me, single('2035-03-07', 'Consulta'));
  const app = await life(google);
  const labels = async () => Object.fromEntries((await app.entries()).map(entry => [entry.title, sendingLabel(entry)]));
  const nothing = { Treino: undefined, Aula: undefined, Consulta: undefined };
  expect(await labels()).toEqual({ ...nothing, Praia: undefined });
  // The series ended in Google, but the occurrence changed apart is still there.
  const halfway = google.fail('offline', sent('DELETE'));
  await app.change(await app.find('Treino'), '2035-03-12', 'following');
  halfway();
  const offline = google.fail('offline', written);
  await app.change(await app.find('Aula'), '2035-03-13', 'following', { title: 'Aula nova' });
  const visit = await app.find('Consulta');
  await app.screen.save({ ...visit, title: 'Retorno' }, visit);
  await app.settled();
  expect(await labels()).toEqual({ Treino: 'Envio pendente', Aula: 'Envio pendente', 'Aula nova': 'Envio pendente', Retorno: 'Envio pendente' });
  offline();
  const refusing = google.fail({ status: 400, reason: 'invalid' }, item => written(item) && !item.path.includes('/treino'));
  await app.sync.syncGoogleCalendars();
  expect(await labels()).toEqual({ Treino: undefined, Aula: 'Envio pendente', 'Aula nova': 'Envio recusado', Retorno: 'Envio recusado' });
  refusing();
  for (const title of ['Aula nova', 'Retorno']) await app.screen.cancelPublish((await app.find(title)).id);
  await app.sync.syncGoogleCalendars();
  expect(await labels()).toEqual(nothing);
});

it('mostra limpa a descrição formatada do Google, e só a reescreve lá quando ela muda', async () => {
  const google = new FakeGoogle({ id: me });
  const formatted = 'Levar:<br><ul><li><b>Rede</b></li><li><a href="https://exemplo.com/mapa">mapa</a></li></ul>';
  const clean = 'Levar:\n• Rede\n• mapa (https://exemplo.com/mapa)';
  const common = 'R&D: se a < b, avisar <equipe@exemplo.com>';
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), description: formatted });
  google.put(me, { ...single('2035-03-06', 'Consulta'), description: common });
  const app = await life(google);
  const text = async (title: string) => google.event(me, (await app.find(title)).googleEventId!)!.description;
  const visit = await app.find('Consulta');
  expect([(await app.find('Treino')).description, visit.description]).toEqual([clean, common]);

  // Another field, and a split, leave the formatting as it is.
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Praia' });
  await app.settled();
  expect(google.writes().at(-1)!.body).toEqual({ summary: 'Praia' });
  await app.change(await app.find('Praia'), '2035-03-19', 'following', { title: 'Praia nova' });
  await app.settled();
  expect([await text('Praia'), await text('Praia nova'), await text('Consulta')]).toEqual([formatted, formatted, common]);

  // Undoing a change gives the formatting back, on its way or already in Google.
  for (const sentFirst of [false, true]) {
    const before = await app.find('Praia nova');
    const edited = { ...before, description: `${clean}\nÁgua` };
    const online = sentFirst ? () => undefined : google.fail('offline', written);
    await app.screen.save(edited, before);
    await app.settled();
    expect(await text('Praia nova')).toBe(sentFirst ? edited.description : formatted);
    await app.screen.undoEdit(before, edited);
    online();
    await app.sync.syncGoogleCalendars();
    expect(await text('Praia nova')).toBe(formatted);
    expect((await app.find('Praia nova')).description).toBe(clean);
  }
});

it('desfaz a edição que tirou a videochamada, e só ela não volta se o Google já a tirou', async () => {
  for (const arrived of [true, false]) {
    const google = new FakeGoogle({ id: me });
    const link = 'https://meet.google.com/abc-defg-hij';
    google.put(me, { ...single('2035-03-06', 'Conversa'), location: 'Sala 1', conferenceData: { conferenceSolution: { key: { type: 'hangoutsMeet' } }, entryPoints: [{ entryPointType: 'video', uri: link }] } });
    const app = await life(google);
    const before = await app.find('Conversa');
    expect(before.meeting).toBe(link);
    const edited = { ...before, title: 'Conversa rápida', location: '', meeting: '' };
    const online = arrived ? () => undefined : google.fail('offline', written);
    await app.screen.save(edited, before);
    await app.settled();
    expect(await app.screen.undoEdit(before, edited)).toBe(arrived);
    const back = { title: 'Conversa', location: 'Sala 1', meeting: arrived ? '' : link };
    expect(await app.find('Conversa')).toMatchObject(back);
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(await app.find('Conversa')).toMatchObject(back);
    expect(google.event(me, 'conversa')).toMatchObject({ summary: 'Conversa', location: 'Sala 1' });
  }
});

it('pergunta do valor só da decoração que o Google diz que foi excluída, e nunca da que sumiu por outro motivo', async () => {
  const google = new FakeGoogle({ id: me }, { id: 'domo' }, { id: 'outra' });
  const decoration = (code: string, id = code.toLowerCase()) => ({ ...single('2035-03-05', `Decoração ${code}`), id, description: `Decoração de R$100\nDecoração do Código Airbnb: ${code}` });
  for (const code of ['HMFORA', 'HMMUDOU', 'HMLISTA', 'HMLIFE', 'HMREFEITA']) google.put('domo', decoration(code));
  google.put('domo', { ...decoration('HMSERIE'), recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] });
  const app = await life(google);
  const asked = async () => (await app.storage.loadDecorationRemovals()).map(item => [item.code, item.title, item.day]);
  const gone = (id: string) => google.put('domo', { id, status: 'cancelled' });
  // Deleted, but Google does not answer whether it was: only the next sync asks.
  gone('hmfora');
  const back = google.fail('offline', ({ path }) => path.endsWith('/events/hmfora'));
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração HMFORA'), await asked()]).toEqual([undefined, []]);
  back();
  // Taken to another agenda, made again with another event, deleted in the Life, or a series: nobody is asked.
  for (const id of ['hmmudou', 'hmrefeita', 'hmserie']) gone(id);
  google.put('outra', { ...decoration('HMMUDOU'), iCalUID: 'outro@google.com' });
  google.put('domo', decoration('HMREFEITA', 'nova'));
  await app.screen.remove(await app.find('Decoração HMLIFE'), undefined, undefined);
  // A whole reading that comes without an event that is still there.
  google.expireCursors();
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const response = await google.fetch(input, init);
    if (!response.ok || !String(input).includes('/calendars/domo/events?')) return response;
    const body = await response.json() as { items: { id: string }[] };
    return Response.json({ ...body, items: body.items.filter(({ id }) => id !== 'hmlista') });
  });
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração HMLISTA'), await asked()]).toEqual([undefined, [['HMFORA', 'Decoração HMFORA', '2035-03-05']]]);
  // It waits for his answer, and comes back if he undoes it.
  await app.sync.syncGoogleCalendars();
  const [removal] = await app.storage.loadDecorationRemovals();
  const undo = await app.screen.settleDecoration(removal!, true);
  expect(await asked()).toEqual([]);
  await undo!();
  expect(await asked()).toHaveLength(1);
});

it('não pergunta do valor da decoração quando a agenda some da conta ou a conta é desconectada', async () => {
  const google = new FakeGoogle({ id: me }, { id: 'domo' });
  google.put('domo', { ...single('2035-03-05', 'Decoração'), description: 'Decoração do Código Airbnb: HMANA' });
  const app = await life(google);
  google.calendar('domo').accounts = [];
  await app.sync.syncGoogleCalendars();
  vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60_000, toFake: ['Date'] });
  await app.sync.syncGoogleCalendars();
  expect([await app.find('Decoração'), await app.storage.loadDecorationRemovals()]).toEqual([undefined, []]);
  google.calendar('domo').accounts = undefined;
  await app.sync.syncGoogleCalendars();
  await app.sync.disconnectGoogle(me);
  await app.sync.syncGoogleCalendars();
  expect([(await app.find('Decoração')).title, await app.storage.loadDecorationRemovals(), await app.storage.listDecorationRemovals()]).toEqual(['Decoração', [], []]);
});

it('não pergunta do valor da decoração levada para outra agenda antes de conseguir ler todas as que podem tê-la', async () => {
  const other = 'outra@exemplo.com';
  for (const [accounts, unread] of [[[me], '/calendars/outra/events'], [[me, other], '/users/me/calendarList']] as const) {
    const google = new FakeGoogle({ id: 'domo', accounts: [me] }, { id: 'outra', accounts: [accounts.at(-1)!] });
    const decoration = { ...single('2035-03-05', 'Decoração'), description: 'Decoração do Código Airbnb: HMANA' };
    google.put('domo', decoration);
    const app = await life(google, [...accounts]);
    google.put('domo', { id: decoration.id, status: 'cancelled' });
    google.put('outra', { ...decoration, iCalUID: 'outro@google.com' });
    const back = google.fail('offline', ({ path, account }) => path.includes(unread) && account === accounts.at(-1));
    await app.sync.syncGoogleCalendars();
    expect([await app.find('Decoração'), await app.storage.loadDecorationRemovals()]).toEqual([undefined, []]);
    back();
    await app.sync.syncGoogleCalendars();
    expect([(await app.find('Decoração')).title, await app.storage.loadDecorationRemovals()]).toEqual(['Decoração', []]);
  }
});
