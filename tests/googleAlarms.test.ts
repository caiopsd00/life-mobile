import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { dismissNextRing, setAlarmActive, withoutEventAlarm } from '../core/alarms/alarmEdits';
import { type Entry, eventAlarms, newEventAlarm } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { androidAt, life, me, phone, series, single } from './support/googleLife';

/** The snooze and the dismissal of an alarm when its commitment of Google changes. */

it('o toque dispensado de um evento do Google volta a valer quando ele muda de horário, na parte da série que mudou', async () => {
  const rings = { all: ['05 11:00', '12 11:00', '19 11:00'], this: ['12 11:00', '19 10:00'], following: ['12 11:00', '19 11:00'] };
  for (const scope of ['all', 'this', 'following'] as const) {
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'));
    const app = await life(google);
    const treino = await app.find('Treino');
    const [alarm] = app.model.eventAlarms(treino);
    await app.screen.save({ ...treino, mode: 'alarm', alarms: [{ ...alarm, alarmOffset: 0, alarmSkipDay: '2035-03-05 2035-03-12' }] }, treino);
    await app.drag(await app.find('Treino'), '2035-03-12', 1 / 24, scope);
    await app.settled();
    expect(await app.alarms('2035-03-01')).toEqual(rings[scope].map(ring => `2035-03-${ring}`));
  }
});

it('desfazer o arrasto devolve também o toque dispensado, no Google e num compromisso só do Life', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, single('2035-03-05', 'Plantão'));
  const app = await life(google);
  const plantao = await app.find('Plantão');
  const alarms = [{ ...app.model.eventAlarms(plantao)[0], alarmOffset: 0, alarmSkipDay: '2035-03-05' }];
  await app.screen.save({ ...plantao, mode: 'alarm', alarms }, plantao);
  const local = { ...app.model.freshEntry('local', null, '2035-03-05'), title: 'Só no Life', mode: 'alarm' as const, alarms };
  await app.screen.save(local);
  for (const title of ['Plantão', 'Só no Life']) {
    const before = await app.find(title);
    const moved = await app.screen.moveTime({ entry: before, day: '2035-03-05' }, 3_600_000);
    if (typeof moved !== 'object') throw new Error('Não moveu.');
    expect((await app.find(title)).alarms![0].alarmSkipDay).toBe('');
    await app.settled();
    await app.screen.undoEdit(moved.before, moved.edited);
    await app.settled();
    expect(await app.find(title)).toMatchObject({ startTime: before.startTime, endTime: before.endTime, alarms: before.alarms });
  }
});

it('mostra e toca no horário novo da série antes de o Google responder, e uma vez só depois', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  const app = await life(google);
  const training = await app.find('Treino');
  await app.screen.save({ ...app.model.changeEntryAlert(training, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, training);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-12', 'all', { startTime: '07:00', endTime: '08:00' });
  await app.settled();
  const seen = async () => [await app.shows('2035-03-01', '2035-03-14'), (await app.alarms('2035-03-01T00:00')).slice(0, 2)];
  const expected = [['2035-03-05 07:00 Treino', '2035-03-12 07:00 Treino'], ['2035-03-05 06:30', '2035-03-12 06:30']];
  expect(await seen()).toEqual(expected);
  online();
  await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-03-14')).toEqual(expected[0]);
  expect(await seen()).toEqual(expected);
});

it('"este e os seguintes" leva a soneca e a dispensa para a parte nova, no Life e no Google, e elas voltam se a divisão é desfeita', async () => {
  const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
  const cases: [string, string, Partial<Entry>?][] = [['life', '2035-03-07'], ['life', '2035-03-05'], ['google', '2035-03-07'], ['google', '2035-03-05'], ['offline', '2035-03-07'],
    // The same days under a new repetition.
    ['google', '2035-03-07', { frequency: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] }]];
  for (const [place, day, rule] of cases) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place !== 'life') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    const { id } = await app.find('Treino');
    const android = androidAt(day, id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    const after = DateTime.fromISO(day).plus({ days: 2 }).toISODate()!;
    await configureAlerts();
    expect(android(), place).toEqual({ snoozed: [id], dismissed: id, next: `${after} 09:30` });
    const online = place === 'offline' ? google.fail('offline') : undefined;
    await app.change(await app.find('Treino'), day, 'following', { title: 'Natação', ...rule });
    const swimming = (await app.find('Natação')).id;
    for (const sent of [false, true]) {
      if (sent) { await app.settled(); await app.sync.syncGoogleCalendars(); }
      await configureAlerts();
      expect(android(), `${place} ${day} ${sent}`).toEqual({ snoozed: [swimming], dismissed: swimming, next: `${after} 09:30` });
    }
    if (online) {
      await app.screen.cancelPublish(swimming);
      online();
      await configureAlerts();
      expect(android()).toEqual({ snoozed: [id], dismissed: id, next: `${after} 09:30` });
      // One occurrence apart, taken back before it went, does the same.
      const again = google.fail('offline');
      await app.change(await app.find('Treino'), day, 'this', { title: 'Praia' });
      const beach = (await app.find('Praia')).id;
      await configureAlerts();
      expect(android()).toEqual({ snoozed: [beach], dismissed: id, next: `${after} 09:30` });
      await app.settled();
      await app.screen.cancelPublish(beach);
      again();
      await configureAlerts();
      expect(android().snoozed).toEqual([id]);
    }
    // At another time it is no longer that ring.
    const last = (await app.entries()).find(entry => entry.id === android().dismissed)!;
    await app.change(last, day, 'following', { startTime: '15:00', endTime: '16:00' });
    await configureAlerts();
    expect(android(), `${place} ${day}`).toMatchObject({ snoozed: [], next: `${day} 14:30` });
    await app.settled();
    vi.useRealTimers();
  }
});

it('o dia mudado à parte leva a soneca e a dispensa quando a série troca de agenda ou muda de hora antes de ele chegar ao Google', async () => {
  const other = 'outra@exemplo.com';
  for (const change of ['agenda', 'time']) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me }, { id: other });
    google.put(me, series('2035-03-05', 'FREQ=DAILY'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Treino'), mode: 'alarm', alarmOffset: 30 }, await app.find('Treino'));
    const online = change === 'time' ? google.fail('offline') : () => undefined;
    await app.change(await app.find('Treino'), '2035-03-07', 'this', { title: 'Praia' });
    await app.change(await app.find('Treino'), '2035-03-08', 'this', { title: 'Rio' });
    await app.settled();
    const ids = async () => [(await app.find('Praia')).id, (await app.find('Rio')).id];
    const [beach, river] = await ids();
    const android = androidAt('2035-03-07', beach!, river);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (change === 'agenda') await app.screen.moveCalendar((await app.find('Treino')).id, app.calendars.find(item => item.googleSource === other)!.id);
    else await app.change(await app.find('Treino'), '2035-03-09', 'all', { startTime: '10:10', endTime: '11:10' });
    online();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const [beachNow, riverNow] = await ids();
    expect([beachNow, riverNow], change).not.toEqual([beach, river]);
    await configureAlerts();
    expect(android(), change).toEqual({ snoozed: [beachNow], dismissed: riverNow, next: `2035-03-09 09:${change === 'time' ? 40 : 30}` });
    await app.settled();
    vi.useRealTimers();
  }
});

it('a parte nova da série só leva a dispensa do mesmo dia dela, também quando é dividida de novo antes do plano, e a série que muda de dia não leva nenhuma', async () => {
  for (const place of ['life', 'google']) for (const change of ['moved', 'all moved', 'split twice']) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    const { id } = await app.find('Treino');
    const android = androidAt('2035-03-07', id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (change === 'moved') {
      // Today's goes to tomorrow, where only the one that was there had been dismissed.
      await app.change(await app.find('Treino'), '2035-03-07', 'following', { startDay: '2035-03-08', endDay: '2035-03-08' });
      await configureAlerts();
      expect(android(), place).toEqual({ snoozed: [], dismissed: id, next: '2035-03-08 09:30' });
    } else if (change === 'all moved') {
      // Tomorrow now rings today's, which nobody dismissed.
      await app.change(await app.find('Treino'), '2035-03-07', 'all', { startDay: '2035-03-08', endDay: '2035-03-08' });
      await configureAlerts();
      expect(android(), place).toEqual({ snoozed: [], dismissed: undefined, next: '2035-03-08 09:30' });
    } else {
      await app.change(await app.find('Treino'), '2035-03-07', 'following', { title: 'Natação' });
      await app.settled();
      await app.sync.syncGoogleCalendars();
      await app.change(await app.find('Natação'), '2035-03-07', 'following', { title: 'Ioga' });
      await configureAlerts();
      const yoga = (await app.find('Ioga')).id;
      expect(android(), place).toEqual({ snoozed: [yoga], dismissed: yoga, next: '2035-03-09 09:30' });
    }
    await app.settled();
    vi.useRealTimers();
  }
});

it.each(['life', 'google'])('desfaz a mudança de uma série com a soneca e a dispensa, antes de ela ir ao Google (%s)', async place => {
  const alarm = { mode: 'alarm' as const, alarmOffset: 30 };
  // Another time loses today's snooze, the new part takes it along and the series on other days lets go of it.
  // The last ones are dragged by two hours.
  const changes: [RecurringScope, (Partial<Entry> | number)?][] = [['this', { startTime: '15:00', endTime: '16:00' }], ['following', { title: 'Natação' }],
    ['all', { startDay: '2035-03-08', endDay: '2035-03-08' }], ['following'], ['all', 120], ['this', 120], ['following', 120]];
  for (const [scope, edit] of changes) {
    if (place === 'google' && !edit) continue;
    const what = `${place} ${scope} ${JSON.stringify(edit)}`;
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    if (place === 'google') google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    if (place === 'life') {
      await app.storage.saveCalendar({ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent', visible: true });
      await app.screen.save({ ...app.model.freshEntry('treino', 'casa', '2035-03-05'), title: 'Treino', startTime: '10:00', endTime: '11:00', zone, frequency: 'daily', ...alarm });
    } else await app.screen.save({ ...await app.find('Treino'), ...alarm }, await app.find('Treino'));
    // A day kept apart before it, which the series carries along.
    await app.change(await app.find('Treino'), '2035-03-12', 'this', { title: 'Prova' });
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const treino = await app.find('Treino');
    const android = androidAt('2035-03-07', treino.id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    const [before, rings, sent] = [await app.entries(), android(), google.writes().length];
    const { occurrenceDraft, recurringOccurrence } = await import('../core/model/recurringEvents');
    const occurrence = recurringOccurrence(treino, '2035-03-07')!;
    if (typeof edit === 'number') await app.screen.moveTime({ entry: treino, day: '2035-03-07' }, edit * 60_000, scope, undefined, true, app.edits.moveSeries);
    else await app.edits.changeSeries({ series: treino, original: treino, occurrence, scope,
      ...(edit ? { edited: { ...occurrenceDraft(treino, occurrence), ...edit }, keepImportedRepeat: true, ...(scope === 'all' ? {} : { newId: 'nova' }) } : {}) }, treino);
    await configureAlerts();
    expect(await app.entries(), what).not.toEqual(before);
    // A sync meanwhile sends nothing. The one that brings a divided series again leaves its days apart out of the part that ends.
    if (place === 'google' && scope === 'following') google.put(me, { ...google.event(me, 'treino')! });
    await app.sync.syncGoogleCalendars();
    await app.said().undo!();
    await configureAlerts();
    await app.settled();
    await app.sync.syncGoogleCalendars();
    const byId = (entries: Entry[]) => [...entries].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(await app.entries()), what).toEqual(byId(before));
    expect(android(), what).toEqual(rings);
    expect(google.writes(), what).toHaveLength(sent);
    vi.useRealTimers();
  }
});

it('desfazer antes do envio uma mudança de dia não cala o toque de outro dia, dispensado quando a série ou um dia dela estava ali', async () => {
  for (const scope of ['following', 'all', 'this'] as const) {
    phone.alarms = {};
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Treino'), mode: 'alarm', alarmOffset: 30 }, await app.find('Treino'));
    google.fail('offline');
    // The 7th goes to the 9th, whose ring is then dismissed; taken back, the ring of the 9th is its own again.
    await app.change(await app.find('Treino'), '2035-03-07', scope, { title: 'Natação', startDay: '2035-03-09', endDay: '2035-03-09' });
    const { id } = await app.find('Natação');
    // The plan with the change has already gone when the ring is dismissed.
    (await import('../core/shared/takenOver')).takeMovedSeries();
    const android = androidAt('2035-03-08', id);
    const { configureAlerts } = await import('../core/alarms/alarms');
    await configureAlerts();
    if (scope !== 'this') expect(android().next, scope).toBe('2035-03-10 09:30');
    await app.settled();
    await app.screen.cancelPublish(id);
    await configureAlerts();
    expect(android().next, scope).toBe('2035-03-09 09:30');
    await app.settled();
    vi.useRealTimers();
  }
});

it('desfazer antes do envio devolve a cada dia o toque como a lista o deixou: dispensado só no mesmo dia e hora', async () => {
  const cases: [RecurringScope, Partial<Entry>, string[], apart?: 'on' | 'without'][] = [
    // The whole series two days ahead: the ring dismissed on the 9th was of another occurrence.
    ['all', { startDay: '2035-03-09', endDay: '2035-03-09' }, []],
    ['all', { title: 'Natação' }, ['09']],
    ['this', { title: 'Natação' }, ['07']],
    ['following', { title: 'Natação' }, ['09']],
    // Dismissed in the series and on again in the day apart.
    ['this', { title: 'Natação' }, [], 'on'],
    // Dismissed in the series, and the day apart without its alarm.
    ['this', { title: 'Natação' }, ['07'], 'without'],
    // Another day, time or advance is another ring.
    ['this', { startDay: '2035-03-08', endDay: '2035-03-08' }, []],
    ['this', { startTime: '10:10', endTime: '11:10' }, []],
    ['following', { startTime: '10:10', endTime: '11:10' }, []],
    ['following', { title: 'Natação', alarms: [{ ...newEventAlarm('primary'), alarmOffset: 10 }] }, []],
  ];
  for (const [scope, edit, dismissed, apart] of cases) {
    const what = `${scope} ${JSON.stringify(edit)} ${apart ?? ''}`;
    const google = new FakeGoogle({ id: me });
    google.put(me, series('2035-03-05', 'FREQ=DAILY;COUNT=20'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Treino'), mode: 'alarm', alarmOffset: 30 }, await app.find('Treino'));
    const dismiss = (id: string, day: string) => app.storage.changeEntries([id], entry => dismissNextRing(entry, eventAlarms(entry)[0], day));
    const { id } = await app.find('Treino');
    await dismiss(id, '2035-03-11');
    if (apart) await dismiss(id, '2035-03-07');
    const [there, online] = [google.event(me, 'treino'), google.fail('offline')];
    await app.change(await app.find('Treino'), '2035-03-07', scope, edit);
    const changed = scope === 'all' ? id : (await app.entries()).find(entry => entry.id !== id)!.id;
    if (apart) await app.storage.changeEntries([changed], entry => apart === 'on' ? setAlarmActive(entry, eventAlarms(entry)[0], true) : { ...entry, ...withoutEventAlarm(entry, eventAlarms(entry)[0].id) });
    else await dismiss(changed, scope === 'this' ? edit.startDay ?? '2035-03-07' : '2035-03-09');
    await app.settled();
    await app.screen.cancelPublish(changed);
    // Moving the whole series had already brought back the one dismissed before.
    const quiet = [...dismissed, ...(scope === 'all' && edit.startDay ? [] : ['11'])];
    expect(await app.alarms('2035-03-06'), what).toEqual(Array.from({ length: 19 }, (_, index) => String(index + 6).padStart(2, '0'))
      .filter(day => !quiet.includes(day)).map(day => `2035-03-${day} 09:30`));
    online();
    const tried = google.writes().length;
    await app.sync.syncGoogleCalendars();
    expect([google.writes().length, google.event(me, 'treino'), (await app.entries()).map(entry => entry.id)], what).toEqual([tried, there, [id]]);
  }
});

it('a parte nova de uma série que o organizador dividiu no Google chega com o despertador da série de antes, só quando o vínculo é seguro', async () => {
  const meeting = (day: string, rule: string, time: string, id: string) => ({ ...series(day, rule, 'Time'), start: at(day, time), end: at(day, '18:00'), id });
  const arrives = async (time: string, id: string, ends = ';UNTIL=20350309T025959Z') => {
    const google = new FakeGoogle({ id: me });
    google.put(me, meeting('2035-03-05', 'FREQ=DAILY;COUNT=20', '10:00', 'time'));
    const app = await life(google);
    await app.screen.save({ ...await app.find('Time'), mode: 'alarm', alarmOffset: 30, ringMinutes: 7, includeInTimeline: true }, await app.find('Time'));
    google.put(me, meeting('2035-03-05', `FREQ=DAILY${ends}`, '10:00', 'time'));
    google.put(me, meeting('2035-03-09', 'FREQ=DAILY;COUNT=5', time, id));
    google.put(me, { ...meeting('2035-03-10', '', '16:00', `${id}_20350310T${time === '10:00' ? '13' : '17'}0000Z`), recurrence: undefined, recurringEventId: id, originalStartTime: at('2035-03-10', time) });
    await app.sync.syncGoogleCalendars();
    const { id: entryId, includeInTimeline, ringMinutes } = (await app.entries()).find(entry => entry.googleEventId === id)!;
    return { next: await app.alarms('2035-03-09T00:00'), kept: [includeInTimeline, ringMinutes],
      tookOver: (await import('../core/shared/takenOver')).tookOver(entryId, (await app.entries()).find(entry => entry.googleEventId === 'time')!.id) };
  };
  const divided = 'time_R20350309T130000';
  const same = await arrives('10:00', divided);
  expect(same).toMatchObject({ kept: [true, 7], tookOver: true });
  // The day changed on its own in the new part rings too.
  expect(same.next.slice(0, 3)).toEqual(['2035-03-09 09:30', '2035-03-10 15:30', '2035-03-11 09:30']);
  const later = await arrives('14:00', divided);
  expect(later).toMatchObject({ kept: [true, 7], tookOver: false });
  expect(later.next[0]).toBe('2035-03-09 13:30');
  // Another event, or a series that did not end there.
  expect((await arrives('10:00', 'outra')).next).toEqual([]);
  expect((await arrives('14:00', divided, ';COUNT=20')).next.every(ring => ring.endsWith('09:30'))).toBe(true);
});
