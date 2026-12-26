import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import type { Calendar, Entry } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { endsWith, guests, life, me, sent, series, single, written } from './support/googleLife';

/** Repeating commitments of Google: what changes, splits or ends them, with the real storage and sync. */

it('muda o dia de uma série no Google junto com a repetição, na série inteira e dali em diante', async () => {
  // "Toda segunda e quarta" goes one day ahead, and so do its last date and the day or week of the month.
  const moves = [
    ['Treino', '2035-03-05', 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20350404T130000Z', '2035-03-14', 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20350406T025959Z'],
    ['Revisão', '2035-03-13', 'FREQ=MONTHLY;BYDAY=2TU', '2035-04-10', 'FREQ=MONTHLY;BYDAY=2WE'],
    ['Aluguel', '2035-03-15', 'FREQ=MONTHLY;BYMONTHDAY=15', '2035-04-15', 'FREQ=MONTHLY;BYMONTHDAY=16'],
  ];
  for (const scope of ['all', 'following'] as const) {
    const google = new FakeGoogle({ id: me });
    for (const [title, day, rule] of moves) google.put(me, series(day, rule, title));
    const app = await life(google);
    for (const [title, , , day] of moves) await app.drag(await app.find(title), day, 1, scope);
    const drawn = await app.shows('2035-03-01', '2035-05-01');
    expect(drawn).toEqual(expect.arrayContaining(['2035-03-15 10:00 Treino', '2035-04-11 10:00 Revisão', '2035-04-16 10:00 Aluguel']));
    await app.settled();
    expect(google.writes().filter(item => item.method === (scope === 'all' ? 'PATCH' : 'POST')).map(item => item.body?.recurrence).sort())
      .toEqual(moves.map(([, , , , rule]) => [`RRULE:${rule}`]).sort());
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(drawn);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(drawn);
  }
});

it('divide ou encerra a série que mudou de dia antes de a mudança chegar ao Google', async () => {
  for (const edit of [{ startTime: '18:00', endTime: '19:00' }, undefined]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    const online = google.fail('offline', written);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    if (!edit) online();
    await app.change(await app.find('Treino'), '2035-03-20', 'following', edit);
    const expected = ['2035-03-06 10:00 Treino', '2035-03-13 10:00 Treino', ...(edit ? ['2035-03-20 18:00 Treino', '2035-03-27 18:00 Treino'] : [])];
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(expected);
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(expected);
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(expected);
  }
});

it('leva inteira ao Google a série que só existia no Life, com os mesmos dias, status e despertadores', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  const agenda = (id: string): Calendar => ({ id, name: id, color: '#60a5fa', mode: 'silent', visible: true });
  for (const id of ['casa', 'sítio']) await app.storage.saveCalendar(agenda(id));
  const { model } = app;
  const rules: [string, Partial<Entry>][] = [
    ['Curso', { frequency: 'weekly', weekdays: [2, 4], until: '2035-04-20', guests: 'ana@exemplo.com' }],
    ['Remédio', { frequency: 'daily', count: 30, until: '2035-04-04', allDay: true }],
  ];
  for (const [title, rule] of rules) {
    const entry = { ...model.freshEntry(title, 'casa', '2035-03-06'), title, startTime: '10:00', endTime: '11:00', ...rule };
    await app.screen.save({ ...model.changeEntryAlert(entry, undefined, 'alarm', true), alarms: [model.newEventAlarm('primary', { alarmOffset: 30, alarmTime: '08:00' })] });
    const of = async (id: string) => (await app.entries()).find(item => item.id === id)!;
    // One day out, one at another time, all of it a day ahead, and later on from a day.
    await app.change(await of(title), '2035-03-08', 'this');
    await app.change(await of(title), '2035-03-13', 'this', { title: `${title} mudado`, ...(rule.allDay ? {} : { startTime: '15:00', endTime: '16:00' }) });
    await app.change(await of(title), '2035-03-06', 'all', { startDay: '2035-03-07', endDay: '2035-03-07', calendarId: 'sítio' });
    expect((await app.entries()).filter(item => item.title.startsWith(title)).map(item => item.calendarId)).toEqual(['sítio', 'sítio']);
    await app.change(await of(title), '2035-03-21', 'following', { title: `${title} novo`, ...(rule.allDay ? {} : { startTime: '18:00', endTime: '19:00' }) });
    await app.screen.save({ ...await of(title), occurrenceStatuses: { '2035-03-16': 'done' } });
  }
  const seen = async () => {
    const items = (await app.entries()).flatMap(entry => model.occurrences(entry, DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-05-01', { zone })));
    return { shows: await app.shows('2035-03-01', '2035-05-01'), alarms: await app.alarms('2035-03-01T00:00'),
      done: items.filter(item => model.eventStatus(item.entry, model.occurrenceStatusKey(item)) === 'done').map(item => `${item.day} ${item.entry.title}`).sort() };
  };
  const before = await seen();
  expect(before.done).toEqual(['2035-03-16 Curso', '2035-03-16 Remédio']);
  for (const [title] of rules) for (const [id, day] of [[title, '2035-03-16'], [`${title}-2035-03-21`, '2035-03-22']]) {
    const entry = (await app.entries()).find(item => item.id === id)!;
    await app.publishSeries(entry, day, { calendarId: app.calendars[0].id }, title === 'Curso' ? me : undefined);
  }
  expect(await seen()).toEqual(before);
  await app.settled();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(before.shows);
  // The day changed on its own went too, with the guests the user confirmed.
  expect(google.emails.sort()).toEqual(['', ' mudado', ' novo'].map(part => `convite ana@exemplo.com: Curso${part}`));
  google.expireCursors();
  await app.sync.syncGoogleCalendars();
  expect(await seen()).toEqual(before);
});

it('a cópia feita com o editor aberto já tem o que foi salvo antes dela, no dia aberto e no alcance escolhido na série', async () => {
  const { googleColorId, googleEventColors } = await import('../core/googleCalendar/update');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;UNTIL=20350309T130000Z'));
  google.put(me, { ...single('2035-03-05', 'Plantão'), attendees: guests });
  const app = await life(google);
  google.fail('offline');

  const plantao = await app.find('Plantão');
  const [{ color }] = googleEventColors;
  await app.screen.save({ ...plantao, title: 'Plantão novo', color, googleColorChoice: googleColorId(color), googleGuests: 'colega@exemplo.com, outra@exemplo.com', emailReminders: [60] }, plantao);
  const copy = await app.screen.copy(plantao, {});
  expect(copy).toMatchObject({ title: 'Plantão novo', color, guests: 'colega@exemplo.com, outra@exemplo.com', emailReminders: [60], googleSource: undefined, googlePush: undefined });
  expect((await app.entries()).some(entry => entry.id === copy.id)).toBe(false);

  const edit = { title: 'Corrida', startTime: '18:00', endTime: '19:00' };
  const drawn = (entry: Entry) => app.model.occurrences(entry, DateTime.fromISO('2035-03-01', { zone }), DateTime.fromISO('2035-04-01', { zone }))
    .map(item => `${item.start.toFormat('dd HH:mm')} ${item.entry.title}`);
  await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent', visible: true });
  await app.screen.save({ ...app.model.freshEntry('yoga', 'casa', '2035-03-05'), title: 'Yoga', zone, startTime: '10:00', endTime: '11:00', frequency: 'daily', until: '2035-03-09' });
  for (const id of [(await app.find('Treino')).id, 'yoga']) {
    const read = async () => (await app.entries()).find(entry => entry.id === id)!;
    const copied = async (day: string, scope: RecurringScope) => {
      const series = await read();
      await app.change(series, day, scope, edit);
      const occurrence = recurringOccurrence(series, day);
      return drawn(await app.screen.copy({ ...occurrenceDraft(series, occurrence), ...edit }, { change: { series, original: series, occurrence, scope, newId: `${id}-${day}` } }));
    };
    expect(await copied('2035-03-07', 'this')).toEqual(['07 18:00 Corrida']);
    expect(await copied('2035-03-08', 'following')).toEqual(['08 18:00 Corrida', '09 18:00 Corrida']);
    expect(await copied('2035-03-06', 'all')).toEqual(['06 18:00 Corrida', '07 18:00 Corrida']);
  }
});

it('muda ou exclui só dali em diante a série que mudou de dia e ainda não foi enviada', async () => {
  for (const edit of [undefined, { title: 'Corrida' }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=4'));
    const app = await life(google);
    const online = google.fail('offline', written);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    online();
    await app.change(await app.find('Treino'), '2035-03-07', 'following', edit);
    await endsWith(app, google, ['2035-03-06 10:00 Treino', ...edit ? ['07', '08', '09'].map(day => `2035-03-${day} 10:00 Corrida`) : []]);
  }
});

it('mostra a série inteira que andou como o Google a deixou assim que ela chega lá', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-06', 'this', { title: 'Prova' });
  await app.change(await app.find('Treino'), '2035-03-08', 'this');
  await app.settled();
  await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
  await app.settled();
  const drawn = ['06', '07', '08', '09', '10'].map(day => `2035-03-${day} 10:00 Treino`);
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(drawn);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(drawn);
});

it('mostra os dias certos da série que já mudou no Google, mas cuja resposta se perdeu', async () => {
  for (const edit of [undefined, { title: 'Corrida' }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-08', 'this');
    google.fail('lost', written, 1);
    const online = google.fail('offline', written);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    await app.sync.syncGoogleCalendars();
    if (edit) await app.change(await app.find('Treino'), '2035-03-07', 'following', edit);
    // Google brings back the day deleted in a series that moves, and the Life shows it even before the change goes again.
    const expected = ['06', '07', '08', '09', '10', '11'].map(day => `2035-03-${day} 10:00 ${edit && day > '06' ? edit.title : 'Treino'}`);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
    await app.settled();
    online();
    await endsWith(app, google, expected);
  }
});

it('mantém as semanas da série de 15 em 15 dias que muda de dia', async () => {
  for (const days of [-1, 3]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=6'));
    const app = await life(google);
    await app.drag(await app.find('Treino'), '2035-03-05', days, 'all');
    const drawn = ['2035-03-05', '2035-03-09', '2035-03-19', '2035-03-23', '2035-04-02', '2035-04-06'].map(day => `${DateTime.fromISO(day).plus({ days }).toISODate()} 10:00 Treino`);
    await endsWith(app, google, drawn);
  }
});

it('diz que a mudança da série já foi ao Google em vez de desfazer, e a série do Life que ia para lá volta inteira', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const change = async (day: string, edit?: Partial<Entry>) => {
    const treino = await app.find('Treino');
    const occurrence = recurringOccurrence(treino, day)!;
    await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope: 'following', keepImportedRepeat: true,
      ...(edit ? { edited: { ...occurrenceDraft(treino, occurrence), ...edit }, newId: day } : {}) }, treino);
  };
  await change('2035-03-08', { title: 'Natação' });
  const { undo } = app.said();
  // Out of the app, what waited goes.
  expect(app.sync.releaseSending()).toBe(true);
  await app.sync.sendQueuedGoogleCreation();
  const there = ['05 10:00 Treino', '06 10:00 Treino', '07 10:00 Treino', '08 10:00 Natação', '09 10:00 Natação'].map(line => `2035-03-${line}`);
  await undo!();
  expect(app.said()).toEqual({ text: 'Já saiu para o Google Agenda e não volta por aqui.' });
  await endsWith(app, google, there);
  // Deleted there right away, with nothing to undo.
  await change('2035-03-07');
  expect(app.said()).toEqual({ text: 'Excluído também no Google Agenda. Isso não volta.' });
  await endsWith(app, google, there.filter(line => !line.startsWith('2035-03-07')));
  // A notice nobody let go of does not keep the change in the phone.
  await change('2035-03-06', { title: 'Corrida' });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  await app.sync.syncGoogleCalendars();
  now.mockRestore();
  expect(google.shows(me, '2035-03-01', '2035-04-01')).toContain('2035-03-06 10:00 Corrida');

  await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
  await app.screen.save({ ...app.model.freshEntry('ioga', 'casa', '2035-04-02'), title: 'Ioga', startTime: '10:00', endTime: '11:00', zone, frequency: 'weekly' });
  await app.change(await app.find('Ioga'), '2035-04-09', 'this', { title: 'Alongamento' });
  const [before, sent] = [await app.entries(), google.writes().length];
  const ioga = await app.find('Ioga');
  const edited = { ...ioga, calendarId: app.calendars.find(item => item.googleSource === me)!.id };
  await app.edits.publish(edited, false, false, undefined, false, { series: ioga, original: ioga, scope: 'all', edited });
  expect((await app.find('Ioga')).googlePending).toBeTruthy();
  await app.said().undo!();
  await app.settled();
  expect(await app.entries()).toEqual(expect.arrayContaining(before));
  expect([(await app.entries()).length, google.writes().length]).toEqual([before.length, sent]);
});

it('o Desfazer da série dividida não traz de volta o dia que foi excluído no Google enquanto isso', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=5'));
  const app = await life(google);
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  const treino = await app.find('Treino');
  const occurrence = recurringOccurrence(treino, '2035-03-08')!;
  await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope: 'following', keepImportedRepeat: true, newId: 'nova',
    edited: { ...occurrenceDraft(treino, occurrence), title: 'Natação' } }, treino);
  google.put(me, { id: 'treino_20350306T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-06', '10:00'), status: 'cancelled' });
  await app.sync.syncGoogleCalendars();
  await app.said().undo!();
  await endsWith(app, google, ['05', '07', '08', '09'].map(day => `2035-03-${day} 10:00 Treino`));
});

it('"este e os seguintes" leva para a parte nova os acompanhantes, o que outros apps guardam no evento e o tipo especial', async () => {
  const google = new FakeGoogle({ id: me });
  const kept = {
    attendees: [guests[0]!, { ...guests[1]!, additionalGuests: 2 }], source: { url: 'https://exemplo.com/pedido/1', title: 'Pedido 1' },
    conferenceData: { conferenceId: 'abc', conferenceSolution: { key: { type: 'addOn' }, name: 'Chamada' }, entryPoints: [{ entryPointType: 'video', uri: 'https://chamada.exemplo.com/abc', passcode: '123' }] },
  };
  const others = { private: { agendador: 'visita-7' }, shared: { projeto: 'horta' } };
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO', 'Visita'), ...kept, extendedProperties: { ...others, private: { ...others.private, lifeCreation: 'visita' } } });
  const focus = { eventType: 'focusTime', focusTimeProperties: { autoDeclineMode: 'declineOnlyNewConflictingInvitations', chatStatus: 'doNotDisturb' } };
  // The Life shows no link for a call only by phone, and Google has no focus time for a whole day.
  const byPhone = { conferenceData: { conferenceSolution: { key: { type: 'addOn' } }, entryPoints: [{ entryPointType: 'phone', uri: 'tel:+550000000000' }] } };
  google.put(me, { ...series('2035-03-06', 'FREQ=WEEKLY;BYDAY=TU', 'Foco'), ...focus, ...byPhone });
  google.put(me, { ...series('2035-04-04', 'FREQ=WEEKLY;BYDAY=WE', 'Escrita'), ...focus });
  const app = await life(google);
  // Google only gives what is asked for.
  const { fields } = google.requests.find(item => item.path.endsWith('/events'))!.query;
  for (const name of [/additionalGuests/, /extendedProperties(?!\()/, /focusTimeProperties/, /source/]) expect(fields).toMatch(name);
  const online = google.fail('offline', written);
  for (const [title, day, edit] of [['Visita', '2035-03-12'], ['Foco', '2035-03-13'], ['Escrita', '2035-04-11', { allDay: true }]] as const) {
    await app.change(await app.find(title), day, 'following', { startTime: '15:00', endTime: '16:00', ...edit });
  }
  await app.settled();
  // Its call goes along as it is: no link is being asked for.
  expect((await app.entries()).flatMap(entry => entry.googlePending ? [entry.googleMeetStatus] : [])).toEqual([undefined, undefined, undefined]);
  online();
  google.requests.length = 0;
  await app.sync.syncGoogleCalendars();
  const [visit, focused, whole] = ['Visita', 'Foco', 'Escrita'].map(title => google.writes().filter(sent('POST')).map(item => item.body as { id: string; summary: string }).find(item => item.summary === title));
  expect(google.event(me, visit!.id)).toMatchObject({ ...kept, attendees: [{ email: me }, { email: 'colega@exemplo.com', additionalGuests: 2 }], extendedProperties: { ...others, private: { agendador: 'visita-7', lifeCreation: visit!.id } } });
  expect(google.event(me, focused!.id)).toMatchObject({ ...focus, ...byPhone });
  expect([google.event(me, whole!.id)!.start, google.event(me, whole!.id)!.eventType]).toEqual([{ date: '2035-04-11' }, undefined]);
  expect(await app.shows('2035-03-01', '2035-03-15')).toEqual(['2035-03-05 10:00 Visita', '2035-03-06 10:00 Foco', '2035-03-12 15:00 Visita', '2035-03-13 15:00 Foco']);
});

it('trocar duas vezes a repetição da primeira parte de uma série dividida, pela lista pronta, não passa por cima da seguinte', async () => {
  const { readyRepeats, seriesLimit } = await import('../core/editor/repeatSummary');
  for (const sent of [true, false]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'));
    const app = await life(google);
    const online = sent ? () => undefined : google.fail('offline');
    const next = async () => { await app.settled(); if (sent) await app.sync.syncGoogleCalendars(); };
    await app.change(await app.find('Treino'), '2035-03-19', 'following', { title: 'Natação' });
    await next();
    for (const id of ['daily', 'weekly', 'workdays']) {
      const first = await app.find('Treino');
      const limit = first.icalSeries ? seriesLimit(first) : first;
      await app.change(first, '2035-03-05', 'all', readyRepeats('2035-03-05', limit).find(item => item.id === id)!.values);
      await next();
    }
    online();
    await endsWith(app, google, [...['05', '06', '07', '08', '09', '12', '13', '14', '15', '16'].map(day => `2035-03-${day} 10:00 Treino`),
      '2035-03-19 10:00 Natação', '2035-03-26 10:00 Natação']);
  }
});
