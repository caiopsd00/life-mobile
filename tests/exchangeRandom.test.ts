import { expect, it } from 'vitest';
import type { Entry } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { chance } from './support/chance';
import { type Lost, type Side, twoSides } from './support/twoSides';

/** Whatever happens on the two sides, in any order and with any message lost, both end the same, and nothing is lost without a word. */

const dayOf = (number: number) => `2035-03-${String(number).padStart(2, '0')}`;
const told = /cuidado pelo celular|O evento mudou|não existe mais|já existe|FOREIGN KEY|de um lugar para outro|mudou durante/;

async function run(seed: number, steps: number) {
  const { next, among, under } = chance(seed);
  const life = await twoSides();
  let made = 0;
  const deleted = new Set<string>();
  const log: string[] = [];
  const entries = async (side: Side) => side.storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await side.storage.loadOverview()).revision);
  const calendars = async (side: Side) => (await side.storage.loadOverview()).calendars;
  const pick = async (side: Side, which: (entry: Entry) => boolean = () => true) => among((await entries(side)).filter(which));

  const change = async (side: Side) => {
    const kind = among(['create', 'create', 'edit', 'edit', 'edit', 'day', 'series', 'series', 'delete', 'agenda', 'prefer', 'move', 'noAgenda']);
    const id = `n${++made}`;
    log.push(`${side === life.phone ? 'celular' : 'servidor'} ${kind} ${id}`);
    switch (kind) {
      case 'create': {
        const agenda = under(0.5) ? among(await calendars(side))?.id ?? null : null;
        const repeats = under(0.4);
        await side.storage.saveEntry({ ...side.model.freshEntry(id, agenda, dayOf(1 + Math.floor(next() * 9)), under(0.3) ? 'alarm' : 'event'), title: id, startTime: '10:00', endTime: '11:00',
          ...(repeats ? { frequency: 'daily', until: dayOf(25) } : {}) });
        return;
      }
      case 'edit': {
        const before = await pick(side);
        if (!before) return;
        const fields = among<Partial<Entry>>([{ title: id }, { location: id }, { description: id }, { startTime: `0${Math.floor(next() * 9)}:15`, endTime: '12:00' }, { color: '#ff0000' }, { status: 'done' },
          { enabled: !before.enabled }, { offsets: [Math.floor(next() * 60)] }, { alarms: [...before.alarms ?? [], side.model.newEventAlarm(id)] }]);
        await side.storage.saveEntry({ ...before, ...fields }, before);
        return;
      }
      case 'day': {
        const before = await pick(side, entry => entry.frequency !== 'none');
        if (!before) return;
        const day = dayOf(10 + Math.floor(next() * 10));
        await side.storage.changeEntries([before.id], entry => ({ ...entry, completed: [...entry.completed.filter(item => item !== day), day], occurrenceStatuses: { ...entry.occurrenceStatuses, [day]: 'done' } }));
        return;
      }
      case 'series': {
        const series = await pick(side, entry => entry.frequency !== 'none' && !entry.icalParentId);
        const occurrence = series && side.recurring.recurringOccurrence(series, dayOf(5 + Math.floor(next() * 18)));
        if (!occurrence) return;
        const scope = among<RecurringScope>(['this', 'this', 'following', 'all']);
        const edited = under(0.7) ? { ...side.recurring.occurrenceDraft(series, occurrence), ...among<Partial<Entry>>([{ title: id }, { startTime: '14:00', endTime: '15:00' }]) } : undefined;
        await side.storage.changeRecurringEvent({ series, original: series, occurrence, scope, keepImportedRepeat: true, ...(edited ? { edited, ...(scope !== 'all' ? { newId: id } : {}) } : {}) });
        return;
      }
      case 'delete': {
        const before = await pick(side);
        if (!before) return;
        await side.storage.deleteEntry(before.id);
        deleted.add(before.id);
        return;
      }
      case 'agenda': await side.storage.saveCalendar({ id, name: id, color: '#00ff00', mode: 'notification', visible: true, ...(under(0.3) ? { preferred: true } : {}) }); return;
      case 'prefer': await side.storage.savePreferredCalendar(among(await calendars(side))?.id ?? null); return;
      case 'move': {
        const before = await pick(side, entry => !entry.icalParentId && entry.frequency === 'none');
        const agenda = among(await calendars(side));
        if (before && agenda) await side.storage.saveEntry({ ...before, calendarId: agenda.id }, before);
        return;
      }
      case 'noAgenda': {
        const agenda = among(await calendars(side));
        if (agenda) await side.storage.deleteCalendar(agenda.id);
      }
    }
  };
  const lose = (): Lost => under(0.25) ? among(['request', 'answer'] as const) : undefined;
  const refused = new Set<string>();
  for (let step = 0; step < steps; step++) {
    const turn = next();
    try {
      if (turn < 0.7) await change(under(0.5) ? life.phone : life.server);
      else if (turn < 0.93) { log.push('conversa'); await life.talk(lose, among([3, 20, 60])); }
      else if (turn < 0.95) { log.push('fecha e abre'); await life.reopen(under(0.5) ? 'phone' : 'server'); }
      else if (turn < 0.98) {
        log.push('passa');
        const answer = await life.talk(lose);
        if (answer) await life.phone.phone.passToServer(['life'], life.cursor);
      } else if (turn < 0.99) { log.push('volta'); await life.server.server.returnToPhone(['life']); }
      else {
        log.push('toma de volta');
        await life.phone.phone.takeBack();
        const kept = life.phone.rows();
        // What is on the phone is right, whatever the server did meanwhile and whatever gets lost.
        for (let tries = 0; tries < 4; tries++) { await life.talk(lose, among([3, 20, 60])); if (under(0.3)) await life.reopen(under(0.5) ? 'phone' : 'server'); }
        await life.talk();
        life.expectSame();
        expect(life.phone.rows()).toEqual(kept);
      }
    } catch (error) {
      if (!told.test((error as Error).message)) throw new Error(`semente ${seed}, passo ${step}: ${(error as Error).message}\n${log.slice(-12).join('\n')}`, { cause: error });
      log.push(`  recusado na hora: ${(error as Error).message.slice(0, 60)}`);
    }
  }
  await life.talk();
  try {
    life.expectSame();
    const all = await entries(life.phone);
    expect(all.filter(entry => entry.icalParentId && !all.some(item => item.id === entry.icalParentId)).map(entry => entry.id)).toEqual([]);
    expect((await calendars(life.phone)).filter(item => item.preferred).length).toBeLessThanOrEqual(1);
    expect(life.phone.ask('SELECT * FROM asked')).toEqual([]);
    for (const side of [life.phone, life.server]) expect(side.ask('SELECT * FROM touched')).toEqual([]);
  } catch (error) { throw new Error(`semente ${seed}: ${(error as Error).message}\n${log.slice(-Number(process.env.LOG ?? 30)).join('\n')}`, { cause: error }); }
  return { refused, log };
}

const [first, seeds] = [Number(process.env.SEED ?? 1), Number(process.env.SEEDS ?? 4)];
it.each(Array.from({ length: seeds }, (_, index) => first + index))('os dois lados terminam iguais, qualquer que seja a ordem (%i)', async seed => { await run(seed, Number(process.env.STEPS ?? 100)); }, 60_000);
