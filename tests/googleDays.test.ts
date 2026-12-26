import { expect, it } from 'vitest';
import type { Entry } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { endsWith, guests, life, me, sent, series, single, written } from './support/googleLife';

/** The days of a series that were changed or deleted on their own, on the way to Google and back. */

const daysMovedInARow = async (movedDays: FakeGoogle['movedDays']) => {
  for (const kept of ['no', 'deleted', 'changed'] as const) {
    const google = new FakeGoogle({ id: me });
    google.movedDays = movedDays;
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
    const app = await life(google);
    if (kept !== 'no') await app.change(await app.find('Treino'), '2035-03-08', 'this', kept === 'changed' ? { title: 'Prova', startTime: '12:00', endTime: '13:00' } : undefined);
    await app.settled();
    const online = google.fail('offline', written);
    // Each change waits for the sending that the one before started, which notes on the event why it could not go.
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Corrida' });
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Natação', mode: 'alarm', alarmEnabled: true, alarmOffset: 30 });
    const drawn = await app.shows('2035-03-01', '2035-05-01');
    expect(drawn).toEqual(['06 10:00 Treino', '07 10:00 Corrida', '08 10:00 Natação', ...kept === 'changed' ? ['08 12:00 Prova'] : [],
      ...kept === 'no' ? ['09 10:00 Treino'] : [], '10 10:00 Treino', '11 10:00 Treino'].map(line => `2035-03-${line}`));
    await app.settled();
    online();
    // The series arrives, and one of them only the next time.
    google.fail({ status: 429, reason: 'rateLimitExceeded' }, item => written(item) && item.path.includes('_'), 1);
    // Google starts over the day it kept apart, which the series draws again.
    await endsWith(app, google, movedDays === 'goAlong' ? drawn : ['06 10:00 Treino', '07 10:00 Corrida', '08 10:00 Natação',
      '09 10:00 Treino', '10 10:00 Treino', '11 10:00 Treino'].map(line => `2035-03-${line}`));
    expect(await app.alarms('2035-03-01T00:00')).toEqual(['2035-03-08 09:30']);
  }
};

it('leva da série encurtada as ocorrências mudadas à parte, mesmo que a internet caia no meio, sem avisar duas vezes', async () => {
  for (const edit of [undefined, { startTime: '18:00', endTime: '19:00', googleNotify: true }]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), attendees: guests });
    for (const day of ['19', '26']) google.put(me, { ...single(`2035-03-${day}`, 'Treino mudado'), id: `treino_203503${day}T130000Z`, recurringEventId: 'treino',
      originalStartTime: at(`2035-03-${day}`, '10:00'), start: at(`2035-03-${day}`, '15:00'), end: at(`2035-03-${day}`, '16:00'), attendees: guests });
    const app = await life(google);
    let deletions = 0;
    google.fail('offline', item => item.method === 'DELETE' && ++deletions === 2);
    await app.change(await app.find('Treino'), '2035-03-12', 'following', edit);
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const left = ['2035-03-05 10:00 Treino', ...(edit ? ['2035-03-12 18:00 Treino', '2035-03-19 18:00 Treino', '2035-03-26 18:00 Treino'] : [])];
    expect(google.shows(me, '2035-03-01', '2035-03-31')).toEqual(left);
    expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(left);
    expect(google.emails.filter(line => line.startsWith('alteração'))).toEqual(['alteração colega@exemplo.com: Treino']);
    expect((await app.storage.listGoogleAccounts())[0].problem).toBeNull();
  }
});

it('guarda a ocorrência mudada que ainda não foi, sem dobrar com a série que volta do Google', async () => {
  for (const undo of [false, true]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    const online = google.fail('offline', written);
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Só hoje', startTime: '18:00', endTime: '19:00' });
    await app.settled();
    // The series changes in Google meanwhile, and the Life has to read the whole agenda again.
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'), summary: 'Treino novo' });
    google.calendar(me).defaultReminders = [{ method: 'popup', minutes: 5 }];
    google.expireCursors();
    await app.sync.syncGoogleCalendars();
    const waiting = ['2035-03-05 10:00 Treino novo', '2035-03-12 18:00 Só hoje', '2035-03-19 10:00 Treino novo'];
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(waiting);
    if (undo) await app.screen.cancelPublish((await app.find('Só hoje')).id);
    const left = undo ? waiting.map(line => line.replace('18:00 Só hoje', '10:00 Treino novo')) : waiting;
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(left);
    online();
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-03-20')).toEqual(left);
    expect(await app.shows('2035-03-01', '2035-03-20')).toEqual(left);
  }
});

it('divide a série sem trazer de volta os dias excluídos, e só a encerra no Google quando a parte nova está lá', async () => {
  const days = (time: string, ...list: string[]) => list.map(day => `2035-03-${day} ${time} Curso`);
  const refused = { status: 400, reason: 'invalid' };
  for (const [problem, then] of [['offline', 'undo'], [refused, 'undo'], [refused, 'edit']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8', 'Curso'), colorId: '10',
      recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
    google.put(me, { id: 'curso_20350310T130000Z', recurringEventId: 'curso', originalStartTime: at('2035-03-10', '10:00'), status: 'cancelled' });
    const whole = days('10:00', '05', '07', '08', '09', '11', '12');
    const shows = async () => [google.shows(me, '2035-03-01', '2035-03-31'), await app.shows('2035-03-01', '2035-03-31')];
    const app = await life(google);
    expect(await shows()).toEqual([whole, whole]);
    const online = google.fail(problem, problem === 'offline' ? undefined : sent('POST'));
    await app.change(await app.find('Curso'), '2035-03-08', 'following', { startTime: '18:00', endTime: '19:00' });
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect(await shows()).toEqual([whole, [...days('10:00', '05', '07'), ...days('18:00', '08', '09', '11', '12')]]);
    const part = (await app.entries()).find(entry => entry.googlePending)!;
    if (then === 'undo') {
      await app.screen.cancelPublish(part.id);
      online();
      await app.sync.syncGoogleCalendars();
      expect(await shows()).toEqual([whole, whole]);
      continue;
    }
    online();
    // Corrected before it went, the new part keeps its days and color.
    await app.screen.save({ ...part, startTime: '19:00', endTime: '20:00' }, part);
    await app.settled();
    const rest = days('19:00', '08', '09', '11', '12');
    expect(await shows()).toEqual([[...days('10:00', '05', '07'), ...rest], [...days('10:00', '05', '07'), ...rest]]);
    expect(google.writes().at(-2)?.body).toMatchObject({ colorId: '10' });
    // The first part gets no class more on the day it ended when its time changes.
    await app.change((await app.entries()).find(entry => entry.googleEventId === 'curso')!, '2035-03-05', 'all', { startTime: '07:00', endTime: '08:00' });
    await app.settled();
    expect(await shows()).toEqual([[...days('07:00', '05', '07'), ...rest], [...days('07:00', '05', '07'), ...rest]]);
  }
});

it('passa a série para o dia inteiro com o fim e os dias excluídos', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...single('2035-03-05', 'Plantão'), recurrence: ['RRULE:FREQ=DAILY;UNTIL=20350309T130000Z', 'EXDATE;TZID=America/Sao_Paulo:20350307T100000'] });
  const app = await life(google);
  await app.change(await app.find('Plantão'), '2035-03-05', 'all', { allDay: true });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  expect(google.event(me, 'plantão')?.recurrence).toEqual(['RRULE:FREQ=DAILY;UNTIL=20350309', 'EXDATE;VALUE=DATE:20350307']);
  const expected = ['05', '06', '08', '09'].map(day => `2035-03-${day} 00:00 Plantão`);
  expect(google.shows(me, '2035-03-01', '2035-03-31')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-03-31')).toEqual(expected);
});

it('a cópia de uma série vai ao Google sem o dia excluído e com o dia mudado à parte no horário dos outros, seja a série do Life ou do Google', async () => {
  const { copyToSave, duplicateEntry } = await import('../core/editor/duplicateEntry');
  const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
  for (const owner of ['life', 'google']) {
    const google = new FakeGoogle({ id: me });
    if (owner === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;UNTIL=20350309T130000Z'));
    const app = await life(google);
    if (owner === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', zone, startTime: '10:00', endTime: '11:00', frequency: 'daily', until: '2035-03-09' });
    }
    await app.change(await app.find('Treino'), '2035-03-07', 'this');
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Corrida', startTime: '18:00', endTime: '19:00' });
    const copied = async () => {
      const treino = await app.find('Treino');
      const copy = duplicateEntry(occurrenceDraft(treino, recurringOccurrence(treino, '2035-03-06')), 'copia', await app.storage.loadSeries(treino.id));
      return copyToSave(copy, { ...copy, title: 'Cópia', calendarId: app.calendars[0].id, startTime: '15:00', endTime: '16:00' });
    };
    // Also before Google has the changed day.
    const waiting = await copied();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    expect((await copied()).recurrenceRange).toEqual(waiting.recurrenceRange);
    await app.screen.publish(await copied(), false);
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const days = ['06', '08', '09'].map(day => `2035-03-${day} 15:00 Cópia`);
    const copies = (lines: string[]) => lines.filter(line => line.endsWith('Cópia'));
    expect(copies(google.shows(me, '2035-03-01', '2035-04-01'))).toEqual(days);
    expect(copies(await app.shows('2035-03-01', '2035-04-01'))).toEqual(days);
  }
});

it('exclui a ocorrência à parte de uma série com uma mudança que ainda não foi enviada', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;COUNT=3;BYDAY=MO'));
  google.put(me, { ...single('2035-03-12', 'Praia'), id: 'treino_20350312T130000Z', recurringEventId: 'treino', originalStartTime: at('2035-03-12', '10:00') });
  const app = await life(google);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Natação' });
  await app.settled();
  online();
  await app.screen.changeSeries({ series: await app.find('Natação'), original: await app.find('Praia'), scope: 'this', notify: false });
  await app.settled();
  for (let round = 0; round < 2; round++) await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(['2035-03-05 10:00 Natação', '2035-03-19 10:00 Natação']);
});

it('exclui "até uma data" a partir de um dia adiado que ainda não foi ao Google, e ele não volta quando outra mudança da série é desfeita', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=8'));
  const app = await life(google);
  const patching = google.fail('offline', ({ method }) => method === 'PATCH');
  await app.drag(await app.find('Treino'), '2035-03-08', 2, 'this');
  await app.settled();
  const entries = await app.entries();
  await app.screen.changeSeries({ series: entries.find(entry => entry.icalSeries)!, original: entries.find(entry => entry.icalParentId)!, scope: 'until', untilDay: '2035-03-11', notify: false });
  // The 9th comes before the day it was put off to.
  const left = ['05', '06', '07', '09', '12'].map(day => `2035-03-${day} 10:00 Treino`);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { title: 'Corrida' });
  await app.settled();
  await app.screen.cancelPublish((await app.find('Corrida')).id);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
  patching();
  online();
  await endsWith(app, google, left);
});

it('salva a série com o envio interrompido, uma ou duas vezes, sem trazer de volta o dia movido ou excluído, com ou sem outra mudança', async () => {
  for (const [edit, again] of [[{}], [{ title: 'Ioga', startTime: '11:00', endTime: '12:00' }], [{}, true], [{ title: 'Ioga', startTime: '11:00', endTime: '12:00' }, true]] as [Partial<Entry>, boolean?][]) {
    const google = new FakeGoogle({ id: me });
    const app = await life(google);
    const agenda = app.calendars.find(item => item.googleSource === me)!.id;
    const online = google.fail('offline');
    await app.screen.publish({ ...app.model.freshEntry('yoga', agenda, '2035-03-05'), title: 'Yoga', startTime: '10:00', endTime: '11:00', zone, frequency: 'weekly', weekdays: [1], mode: 'silent' }, false);
    await app.settled();
    await app.screen.cancelPublish('yoga');
    online();
    await app.drag(await app.find('Yoga'), '2035-03-12', 1, 'this');
    const kept = async () => (await app.entries()).find(entry => entry.id === 'yoga')!;
    await app.change(await kept(), '2035-03-19', 'this');
    // Opened as its editor opens it, on the first day and with no occurrence chosen.
    const publish = async (edit: Partial<Entry>) => {
      const entry = await kept();
      await app.screen.publishSeries({ series: entry, original: entry, scope: 'all', edited: { ...entry, ...edit } }, {});
    };
    if (again) {
      const back = google.fail('offline');
      await publish({});
      await app.settled();
      await app.screen.cancelPublish('yoga');
      back();
    }
    await publish(edit);
    const [title, time] = edit.title ? [edit.title, edit.startTime] : ['Yoga', '10:00'];
    // The day moved on its own already left the series in the first try.
    const days = ['2035-03-05', '2035-03-13', '2035-03-26'].map(day => again && day === '2035-03-13' ? `${day} 10:00 Yoga` : `${day} ${time} ${title}`);
    await app.settled();
    for (let round = 0; round < 3; round++) await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(days);
    expect(await app.shows('2035-03-01', '2035-04-01')).toEqual(days);
  }
});

it('ao mudar só o fim ou a repetição da série, os dias excluídos ou mudados à parte seguem fora dela, antes mesmo de sincronizar', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8'), recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-07', 'this');
  await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Corrida' });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const days = (...list: string[]) => ['2035-03-05 10:00 Treino', '2035-03-08 10:00 Corrida', ...list.map(day => `2035-03-${day} 10:00 Treino`)];
  for (const [edit, left] of [[{}, days('09', '10', '11', '12', '13', '14')],
    [{ frequency: 'weekly', weekdays: [1, 2, 3, 4, 5] }, days('09', '12', '13', '14')]] as [Partial<Entry>, string[]][]) {
    const online = google.fail('offline');
    await app.change(await app.find('Treino'), '2035-03-09', 'all', { frequency: 'daily', until: '2035-03-14', ...edit });
    await app.settled();
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
    online();
    await endsWith(app, google, left);
  }
});

it('sem internet, mudar o fim e depois mover a série, ou o contrário, leva junto o dia excluído na regra', async () => {
  const end = { frequency: 'daily', until: '2035-03-11' } as const;
  for (const [edits, days, time] of [[['end', 'move'], ['06', '08', '09', '10', '11', '12'], '10:00'], [['move', 'end'], ['06', '08', '09', '10', '11'], '10:00'],
    [['hour', 'end'], ['05', '07', '08', '09', '10', '11'], '11:00']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=DAILY;COUNT=8'), recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;TZID=America/Sao_Paulo:20350306T100000'] });
    const app = await life(google);
    const online = google.fail('offline');
    for (const edit of edits) {
      const entry = await app.find('Treino');
      await (edit === 'move' ? app.drag(entry, '2035-03-09', 1, 'all') : app.change(entry, '2035-03-09', 'all', edit === 'end' ? end : { startTime: '11:00', endTime: '12:00' }));
      await app.settled();
    }
    const left = days.map(day => `2035-03-${day} ${time} Treino`);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(left);
    online();
    await endsWith(app, google, left);
  }
});

it('leva a ocorrência depois da mudança da série que ainda esperava, mesmo que o primeiro envio falhe', async () => {
  const weekly = { frequency: 'weekly', weekdays: [1], until: '2035-03-26' } as const;
  for (const repeats of [true, false]) for (const removed of [true, false]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, repeats ? series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4') : single('2035-03-05', 'Treino'));
    const app = await life(google);
    const online = google.fail('offline');
    const training = await app.find('Treino');
    if (repeats) await app.change(training, '2035-03-12', 'all', { startTime: '07:00', endTime: '08:00' });
    else await app.screen.save({ ...training, ...weekly, weekdays: [1] }, training);
    if (!removed) await app.change(await app.find('Treino'), '2035-03-12', 'this', { startTime: '18:00', endTime: '19:00' });
    await app.settled();
    online();
    if (removed) await app.change(await app.find('Treino'), '2035-03-12', 'this');
    else google.fail({ status: 429, reason: 'rateLimitExceeded' }, written, 1);
    const time = repeats ? '07:00' : '10:00';
    await endsWith(app, google, [`2035-03-05 ${time} Treino`, ...removed ? [] : ['2035-03-12 18:00 Treino'], `2035-03-19 ${time} Treino`, `2035-03-26 ${time} Treino`]);
  }
});

// Two cases: together they take longer than one may on a busy computer.
it('leva os dias seguidos mudados depois de a série diária mudar de dia, também quando o Google já tem o dia seguinte à parte', () => daysMovedInARow('startOver'));

it('leva os dias seguidos mudados também quando o Google leva junto com a série o dia que ele já tinha à parte', () => daysMovedInARow('goAlong'));

it('não perde o que mudou no dia que o Google já tinha à parte quando a série também muda de dia', async () => {
  for (const movedDays of ['startOver', 'goAlong'] as const) {
    const google = new FakeGoogle({ id: me });
    google.movedDays = movedDays;
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
    await app.change(await app.find('Treino'), '2035-03-19', 'this', { title: 'Simulado' });
    await app.settled();
    const online = google.fail('offline', written);
    const apart = await app.find('Prova');
    await app.screen.save({ ...apart, title: 'Prova final' }, apart);
    await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
    await app.settled();
    online();
    google.fail({ status: 500, reason: 'backendError' }, written, 1);
    // Only what had not reached Google yet goes over the days it starts over.
    await endsWith(app, google, ['2035-03-06 10:00 Treino', '2035-03-12 10:00 Prova final',
      movedDays === 'goAlong' ? '2035-03-19 10:00 Simulado' : '2035-03-20 10:00 Treino', '2035-03-27 10:00 Treino']);
  }
});

it('a série que voltou para a hora de antes com um fim novo, e cuja resposta se perdeu, não deixa para trás o dia mudado depois do fim', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=6'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-03-10', 'this', { title: 'Praia' });
  await app.settled();
  await app.sync.syncGoogleCalendars();
  const online = google.fail('offline');
  await app.drag(await app.find('Treino'), '2035-03-05', 1, 'all');
  await app.drag(await app.find('Treino'), '2035-03-06', -1, 'all');
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'daily', until: '2035-03-07' });
  await app.settled();
  online();
  google.fail('lost', ({ method }) => method === 'PATCH', 1);
  await app.sync.sendQueuedGoogleCreation();
  await endsWith(app, google, ['05', '06', '07'].map(day => `2035-03-${day} 10:00 Treino`));
});

it('leva o dia mudado antes da repetição nova que não tem esse dia', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  const app = await life(google);
  const online = google.fail('offline', written);
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Só hoje' });
  const training = await app.find('Treino');
  await app.screen.save({ ...training, icalSchedule: undefined, icalSeries: undefined, frequency: 'monthly', weekdays: [] }, training);
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-05 10:00 Treino', '2035-03-12 10:00 Só hoje', '2035-04-05 10:00 Treino']);
});

it('convida para o dia mudado à parte quem entrou na série que ainda esperava', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'), attendees: guests });
  const app = await life(google);
  const online = google.fail('offline', written);
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { googleGuests: 'colega@exemplo.com, nova@exemplo.com' });
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-05 10:00 Treino', '2035-03-12 10:00 Prova', '2035-03-19 10:00 Treino']);
  for (const title of ['Treino', 'Prova']) expect((await app.find(title)).googleDetails?.attendees?.map(guest => guest.email)).toContain('nova@exemplo.com');
});

it('encerra a série com o que mudou à parte mesmo sem a resposta do Google, e a repetição nova não herda esse fim', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=6'));
  const app = await life(google);
  await app.change(await app.find('Treino'), '2035-04-02', 'this', { startTime: '18:00', endTime: '19:00' });
  await app.settled();
  google.fail('lost', written, 1);
  await app.change((await app.entries()).find(entry => !entry.icalParentId)!, '2035-03-19', 'following');
  const online = google.fail('offline');
  const training = await app.find('Treino');
  await app.screen.save({ ...training, icalSchedule: undefined, icalSeries: undefined, frequency: 'weekly', weekdays: [1], until: '2035-04-09' }, training);
  // The day changed on its own was deleted with the end of the series, and stays out in Google too.
  const expected = ['2035-03-05', '2035-03-12', '2035-03-19', '2035-03-26', '2035-04-09'].map(day => `${day} 10:00 Treino`);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expect.arrayContaining(expected));
  await app.settled();
  online();
  await endsWith(app, google, expected);
});

it('"este e os seguintes" mudando só o fim da repetição mantém fora o dia excluído da série do Google; uma repetição nova recomeça', async () => {
  const shown = (days: string[], title: string) => days.map(day => `2035-03-${day} 10:00 ${title}`);
  for (const [edit, days] of [
    [{ until: '2035-03-26' }, ['12', '26']],
    // The whole of what is left goes to Tuesdays, and the day out of it too.
    [{ until: '2035-03-27', startDay: '2035-03-13', endDay: '2035-03-13' }, ['13', '27']],
    [{ until: '2035-03-21', weekdays: [1, 3] }, ['12', '14', '19', '21']],
  ] as [Partial<Entry>, string[]][]) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
    const app = await life(google);
    await app.change(await app.find('Treino'), '2035-03-19', 'this');
    await app.settled();
    await app.change(await app.find('Treino'), '2035-03-12', 'following', { frequency: 'weekly', title: 'Natação', ...edit });
    const expected = [...shown(['05'], 'Treino'), ...shown(days, 'Natação')];
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
    await endsWith(app, google, expected);
  }
});

it('um dia mudado numa repetição que o Google nem chegou a ter vai como evento próprio quando a repetição muda de novo, com ou sem a série mudar de hora, ou é desfeita', async () => {
  for (const [undone, time] of [[false, '10:00'], [false, '12:00'], [true, '10:00']] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, { ...series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'), attendees: guests });
    const app = await life(google);
    const online = google.fail('offline');
    await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'daily', until: '2035-03-19' });
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Praia', startTime: '15:00', endTime: '16:00' });
    if (undone) await app.screen.cancelPublish((await app.find('Treino')).id);
    else await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'weekly', weekdays: [1], until: '2035-03-19' });
    if (time !== '10:00') await app.change(await app.find('Treino'), '2035-03-05', 'all', { startTime: time, endTime: '13:00' });
    await app.settled();
    online();
    await endsWith(app, google, [`2035-03-05 ${time} Treino`, '2035-03-08 15:00 Praia', `2035-03-12 ${time} Treino`, `2035-03-19 ${time} Treino`]);
    expect((await app.find('Praia')).googleDetails?.attendees?.map(({ email }) => email)).toEqual(guests.map(({ email }) => email));
    expect(google.emails).toEqual([]);
  }
});

it('um dia mudado sem internet não some quando a repetição nova o deixa de fora e ainda começa em outro dia', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'));
  const app = await life(google);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Praia' });
  await app.change(await app.find('Treino'), '2035-03-05', 'all', { frequency: 'weekly', weekdays: [3], until: '2035-03-21' });
  await app.settled();
  online();
  await endsWith(app, google, ['2035-03-07 10:00 Treino', '2035-03-12 10:00 Praia', '2035-03-14 10:00 Treino', '2035-03-21 10:00 Treino']);
});

it('antes de mover a série inteira do Google, conta os dias mudados ou excluídos à parte que voltariam ao padrão, e só então', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=10'));
  const app = await life(google);
  const asks = async (minutes: number, scope: RecurringScope = 'all', day = '2035-03-06') => {
    const entry = await app.find('Treino');
    return app.screen.moveTime({ entry, day }, minutes * 60_000, scope);
  };
  const before = ['2035-03-07 10:00 Prova', '2035-03-08 10:00 Treino'];
  await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Prova' });
  await app.change(await app.find('Treino'), '2035-03-09', 'this');
  await app.settled();
  await app.sync.syncGoogleCalendars();
  expect([await asks(60), await asks(1440), await asks(60, 'following', '2035-03-05')]).toEqual([2, 2, 2]);
  expect((await app.shows('2035-03-07', '2035-03-10'))).toEqual(before);
  // Another repetition or name takes nothing back, and neither does a part of the series.
  const { daysStartingOver } = app.storage;
  const entry = await app.find('Treino');
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', edited: { ...entry, title: 'Corrida' } })).toBe(0);
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', keepImportedRepeat: false,
    edited: { ...entry, frequency: 'weekly', weekdays: [1, 2, 3], until: '' } })).toBe(0);
  // Without a repetition there are no others to be like.
  expect(await daysStartingOver({ series: entry, original: entry, scope: 'all', keepImportedRepeat: false,
    edited: { ...entry, frequency: 'none', startDay: '2035-03-06', endDay: '2035-03-06' } })).toBe(0);
  expect(await asks(60, 'following', '2035-03-12')).toBeUndefined();
  await app.settled();
  // Once moved there is nothing left to lose, and a series without days of its own never asks.
  await app.screen.moveTime({ entry: await app.find('Treino'), day: '2035-03-06' }, 3_600_000, 'all', undefined, true);
  await app.settled();
  expect(await asks(60)).toBeUndefined();
});
