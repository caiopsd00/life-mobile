import { appendFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import type { Entry } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { chance } from './support/chance';
import { at, FakeGoogle, zone } from './support/fakeGoogle';
import { type Lost, type Side, twoSides } from './support/twoSides';

/**
 * Whatever is done on the phone, on the computer and in Google itself, with agendas going from one side to the other and any answer
 * lost, the three end with the same days: nothing twice and nothing missing.
 */

const me = 'eu@exemplo.com';
const family = 'familia@group.calendar.google.com';
const dayOf = (number: number) => `2035-03-${String(number).padStart(2, '0')}`;
/** What each side may answer instead of making a change. */
const told = /cuidado pelo celular|O evento mudou|não existe mais|já existe|FOREIGN KEY|de um lugar para outro|mudou durante|Network request failed|Espere |ainda não chegou ao Google|mudou na sincronização|O Google não confirmou|não está mais|não aceita|Abra a série|Sincronize|ainda está indo|recusou|não recebe|Escolha uma agenda|Autorize o envio|O envio já terminou|Não foi possível falar com o Google|Numa ocorrência de uma série do Google/;

async function run(seed: number, steps: number) {
  const { next, among, under } = chance(seed);
  const google = new FakeGoogle({ id: me, summary: 'Eu', primary: true }, { id: family, summary: 'Família' });
  for (let i = 0; i < 4; i++) google.put(among([me, family]), { id: `g${i}`, summary: `g${i}`, start: at(dayOf(3 + i), '10:00'), end: at(dayOf(3 + i), '11:00'), ...(i % 2 ? { recurrence: ['RRULE:FREQ=DAILY;COUNT=9'] } : {}) });
  const life = await twoSides(google);
  // Alone, the phone does what it always did: what fails there too is not of the two sides.
  const alone = !!process.env.ALONE;
  await life.pass(alone ? [] : among([[], [], [family], [me, family], [me, family, '*']]));
  let made = 0;
  const log: string[] = [];
  const entries = async (side: Side) => side.storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await side.storage.loadOverview()).revision);
  const agendas = async (side: Side) => (await side.storage.loadOverview()).calendars.filter(({ googleSource }) => googleSource);
  const pick = async (side: Side, which: (entry: Entry) => boolean = () => true) => among((await entries(side)).filter(which));
  const nameOf = (side: Side) => side === life.phone ? 'celular' : 'servidor';

  const change = async (side: Side) => {
    const kind = among(['create', 'create', 'edit', 'edit', 'edit', 'series', 'series', 'delete', 'move', 'publish', 'stop', 'day']);
    const id = `n${++made}`;
    const note = (what?: string) => log.push(`${nameOf(side)} ${kind} ${id} ${what ?? ''}`);
    switch (kind) {
      case 'create': {
        const agenda = among(await agendas(side));
        const day = dayOf(1 + Math.floor(next() * 9));
        note(agenda.name);
        await side.storage.queueGoogleCreation({ ...side.model.freshEntry(id, agenda.id, day, 'event'), title: id, startTime: '10:00', endTime: '11:00', endDay: day, zone,
          ...(under(0.4) ? { frequency: 'daily', until: dayOf(20) } : {}) });
        return;
      }
      case 'edit': {
        const before = await pick(side);
        if (!before) return;
        note(before.title);
        const fields = among<Partial<Entry>>([{ title: id }, { location: id }, { description: id }, { startTime: `0${1 + Math.floor(next() * 8)}:15`, endTime: '12:00' }, { status: 'done' }, { offsets: [Math.floor(next() * 60)] }]);
        await side.storage.saveEntry({ ...before, ...fields }, before);
        return;
      }
      case 'day': {
        const before = await pick(side, entry => entry.frequency !== 'none' || !!entry.icalSeries);
        if (!before) return;
        const day = dayOf(5 + Math.floor(next() * 10));
        note(`${before.title} ${day}`);
        await side.storage.changeEntries([before.id], entry => ({ ...entry, completed: [...entry.completed.filter(item => item !== day), day], occurrenceStatuses: { ...entry.occurrenceStatuses, [day]: 'done' } }));
        return;
      }
      case 'series': {
        const series = await pick(side, entry => (entry.frequency !== 'none' || !!entry.icalSeries) && !entry.icalParentId);
        const occurrence = series && side.recurring.recurringOccurrence(series, dayOf(4 + Math.floor(next() * 12)));
        if (!occurrence) return;
        const scope = among<RecurringScope>(['this', 'this', 'following', 'all']);
        const edit = under(0.7) ? among<Partial<Entry>>([{ title: id }, { startTime: '14:00', endTime: '15:00' }]) : undefined;
        note(`${series.title} ${scope} ${occurrence.day} ${edit ? JSON.stringify(edit) : 'excluir'}`);
        const action = { series, original: series, occurrence, scope, keepImportedRepeat: true, ...(edit ? { edited: { ...side.recurring.occurrenceDraft(series, occurrence), ...edit }, ...(scope !== 'all' ? { newId: id } : {}) } : {}) };
        if (edit || !series.googleSource) await side.storage.changeRecurringEvent(action);
        else {
          const current = await side.first.withSeriesInGoogle(action);
          await side.events.removeGoogleEvent(current.original.id, current);
        }
        return;
      }
      case 'delete': {
        const before = await pick(side, entry => !entry.googlePending);
        if (!before) return;
        note(before.title);
        await (before.googleSource ? side.events.removeGoogleEvent(before.id) : side.storage.deleteEntry(before.id));
        return;
      }
      case 'move': {
        const before = await pick(side, entry => !!entry.googleSource && !entry.icalParentId);
        const target = before && (await agendas(side)).find(({ googleSource }) => googleSource !== before.googleSource);
        if (!target) return;
        note(before.title);
        if (side.sync.releaseSending()) await side.sync.sendQueuedGoogleCreation();
        await side.events.moveGoogleEventToAgenda(before.id, target.id);
        return;
      }
      case 'publish': {
        const day = dayOf(1 + Math.floor(next() * 9));
        const entry = { ...side.model.freshEntry(id, null, day, 'event'), title: id, startTime: '10:00', endTime: '11:00', endDay: day, zone };
        note();
        await side.storage.saveEntry(entry);
        await side.storage.queueGoogleCreation({ ...entry, calendarId: among(await agendas(side)).id });
        return;
      }
      case 'stop': {
        const waiting = await pick(side, entry => !!entry.googlePending);
        if (!waiting) return;
        note(waiting.title);
        await side.sync.stopGoogleCreation(waiting.id);
      }
    }
  };
  const outside = () => {
    const calendar = among([me, family]);
    const id = under(0.5) ? `f${++made}` : `g${Math.floor(next() * 4)}`;
    const known = google.event(calendar, id);
    if (!known && !id.startsWith('f') || known?.status === 'cancelled') return;
    log.push(`Google muda ${id}`);
    google.put(calendar, known ? { ...known, summary: `${id}-${++made}` } : { id, summary: id, start: at(dayOf(12), '08:00'), end: at(dayOf(12), '09:00') });
  };
  const lose = (): Lost => under(0.2) ? among(['request', 'answer'] as const) : undefined;
  for (let step = 0; step < steps; step++) {
    const turn = alone ? next() * 0.9 : next();
    life.offline = under(0.1);
    const fixed = under(0.15) ? google.fail(among(['offline', 'lost'] as const), ({ method }) => method !== 'GET', 1) : undefined;
    try {
      if (turn < 0.55) await change(alone || under(0.5) ? life.phone : life.server);
      else if (turn < 0.62) outside();
      else if (turn < 0.75) { log.push('conversa'); await life.talk(lose, among([5, 60])); }
      else if (turn < 0.9) { const side = under(0.5) ? life.phone : life.server; log.push(`${nameOf(side)} sincroniza`); await side.sync.syncGoogleCalendars(); }
      else if (turn < 0.92) { log.push('fecha e abre'); await life.reopen(under(0.5) ? 'phone' : 'server'); }
      else if (turn < 0.97) {
        const parts = among([['life'], [family], [me], [me, family, '*']]);
        log.push(`passa ${parts.join(' ')}`);
        if (await life.talk(lose)) await life.phone.phone.passToServer(parts, life.cursor);
      } else { const parts = among([['life'], [family], [me]]); log.push(`volta ${parts.join(' ')}`); await life.server.server.returnToPhone(parts); }
    } catch (error) {
      if (!told.test((error as Error).message)) throw new Error(`semente ${seed}, passo ${step}: ${(error as Error).message}\n${log.slice(-14).join('\n')}`, { cause: error });
      log.push(`  não feito: ${(error as Error).message.slice(0, 70)}`);
    }
    fixed?.();
  }
  life.offline = false;
  for (let i = 0; i < 4; i++) { await life.phone.sync.syncGoogleCalendars(); await life.server.sync.syncGoogleCalendars(); await life.talk(); }
  try {
    life.expectSame();
    const all = await entries(life.phone);
    const stuck = all.filter(entry => entry.googlePush || entry.googlePending);
    expect(stuck.map(({ id, title, googlePush }) => `${title} ${JSON.stringify(googlePush ?? life.server.ask('SELECT o.*, c.* FROM google_outbox o LEFT JOIN google_creations c ON c.entry_id = o.entry_id WHERE o.entry_id = ?', id))}`)).toEqual([]);
    const [from, to] = [1, 30].map(day => DateTime.fromISO(dayOf(day), { zone }));
    for (const source of [me, family]) {
      const shown = all.filter(entry => entry.googleSource === source).flatMap(entry => life.phone.model.occurrences(entry, from, to)).filter(({ start }) => +start >= +from)
        .map(({ start, entry }) => `${start.setZone(zone).toFormat('yyyy-MM-dd HH:mm')} ${entry.title}`).sort();
      expect(shown).toEqual(google.shows(source, dayOf(1), dayOf(30)).sort());
    }
  if (process.env.SHOW) appendFileSync(process.env.SHOW, `${seed}\n${log.join('\n')}\n`);
  } catch (error) { throw new Error(`semente ${seed}: ${(error as Error).message}\n${log.slice(-Number(process.env.LOG ?? 40)).join('\n')}`, { cause: error }); }
}

const [first, seeds] = [Number(process.env.SEED ?? 1), Number(process.env.SEEDS ?? 3)];
it.each(Array.from({ length: seeds }, (_, index) => first + index))('celular, servidor e Google terminam iguais, qualquer que seja a ordem (%i)', async seed => { await run(seed, Number(process.env.STEPS ?? 60)); }, 60_000);
