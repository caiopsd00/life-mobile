import type { Database } from './database';
import { changedCreation, creationEdits, type GoogleCreateBody } from '../googleCalendar/create';
import type { AssistantMessage } from '../assistant/history';
import type { GooglePush } from '../googleCalendar/types';
import { type Calendar, type Entry, validateEntry } from '../model';
import { ChangedInBoth, joinEdits, joinRequest, joinValues, sameValue } from '../model/joinEdits';
import type { AskedRow } from '../protocol/exchangeFormat';
import type { MirrorKey, MirrorRow, SharedTable } from '../protocol/mirrorFormat';
import { deleteLocalEntry, isBooked } from './entryRows';
import { holds, putRow, readRow } from './rows';
import { Refused } from './sides';

/**
 * A change of the phone made over the rows as they are on the server. Where they are as the phone had them, it goes in as it was
 * made there, with nothing worked out again; where they changed meanwhile, it is joined field by field, or refused whole.
 */

type Step = { table: SharedTable; key: MirrorKey; before: MirrorRow | null; after: MirrorRow | null; current: MirrorRow | null; fits: boolean };
const bodyOf = <T>(row: MirrorRow) => JSON.parse(row.body as string) as T;
/** Whether the user already said what to do with what a message of the Assistant proposes. */
const decided = (row: MirrorRow | null) => {
  const { action, batch } = row ? bodyOf<Partial<AssistantMessage>>(row) : {};
  return (action?.state ?? batch?.state ?? 'pending') !== 'pending';
};
const withBody = (row: MirrorRow, body: unknown): MirrorRow => ({ ...row, body: JSON.stringify(body) });

const named = (rows: { table: SharedTable; before: MirrorRow | null; after: MirrorRow | null }[]) => {
  const row = rows.find(({ table }) => table === 'entries') ?? rows.find(({ table }) => table === 'calendars');
  const shown = row?.after ?? row?.before;
  const { title, name } = shown ? bodyOf<{ title?: string; name?: string }>(shown) : {};
  return `“${title || name || 'Sem título'}”`;
};
const elsewhere = 'também mudou no computador, e ficou como está lá.';
const gone = 'não existe mais: foi excluído no computador ou no Google Agenda, ou dependia de uma mudança que não entrou.';
const alreadySent = 'já tinha ido para o Google Agenda, e ficou como está lá.';

/** The record the change is about under the name it has now, when the server gave it another one. */
async function successor(db: Database, id: string) {
  const next = await db.getFirstAsync<{ id: string }>('SELECT id FROM handed WHERE former = ? ORDER BY at DESC, rowid DESC LIMIT 1', id);
  return next ? { id: next.id, row: await readRow(db, 'entries', [next.id]) } : undefined;
}

const ofGoogle = (entry: Entry) => !!entry.googleSource;

/** What went with a change that is not made: only one of them did not fit, and the others go back too. */
function together(steps: Step[]) {
  const records = steps.filter(({ table, before }) => table === 'entries' && !(before && bodyOf<Entry>(before).icalParentId));
  // A series that is divided is one change, though it leaves two records.
  return records.length > 1 && records.every(({ before }) => before) ? ` As ${records.length} mudanças feitas juntas voltaram ao que eram.` : '';
}

/** Joins what does not fit; nothing is written yet. */
async function join(db: Database, steps: Step[]) {
  const made = steps.map(step => ({ ...step }));
  // Records made out of others, or gone with them, only make sense with those as they were.
  const whole = steps.some(({ table, before, after }) => (!before || !after) && (table === 'entries' || table === 'google_creations' || table === 'google_outbox'));
  const entry = (id: string) => made.find(({ table, key }) => table === 'entries' && key[0] === id);
  for (const step of made) if (!step.fits) {
    const { table, key, before, after, current } = step;
    const record = table === 'google_outbox' ? entry(key[0] as string) : undefined;
    const name = named([record ?? step]);
    /** What of it changed on both sides, said with its own name. */
    const either = <T>(join: () => T) => {
      try { return join(); } catch (error) { throw error instanceof ChangedInBoth ? new Refused(`${name} ${elsewhere}`) : error; }
    };
    switch (table) {
      case 'entries': {
        if (!after) {
          // Gone on both sides, or a commitment of the Life alone: the phone deletes it whatever changed in it.
          if (current && ofGoogle(bodyOf(current))) either(() => joinEdits(bodyOf(current), bodyOf(before!), bodyOf(before!), true));
          break;
        }
        if (!before) throw new Refused(`${name} ${elsewhere}`);
        let now = current;
        if (!now && !whole) {
          const next = await successor(db, key[0] as string);
          if (next?.row) { step.key = [next.id]; now = next.row; }
        }
        if (!now) throw new Refused(`${name} ${gone}`);
        const joined = either(() => joinEdits(bodyOf(now), bodyOf(before), bodyOf(after), whole));
        const invalid = validateEntry(joined);
        if (invalid) throw new Refused(`${name} ${elsewhere}`);
        step.after = { ...withBody(now, joined), calendar_id: joined.calendarId };
        break;
      }
      case 'google_outbox': {
        const waits = current && before && current.attempted === before.attempted;
        if (!after) { if (!waits) throw new Refused(`${name} ${alreadySent}`); break; }
        if (!before) throw new Refused(`${name} ${elsewhere}`);
        const [was, then] = [bodyOf<GoogleCreateBody>(before), bodyOf<GoogleCreateBody>(after)];
        const changed = !sameValue(was, then);
        if (current) {
          const now = bodyOf<GoogleCreateBody>(current);
          const plain = ({ edited: _edited, ...body }: GoogleCreateBody) => body as GoogleCreateBody;
          const body = changed ? changedCreation(now, either(() => joinRequest(plain(now), plain(was), plain(then))), !!current.attempted) : now;
          // With what the user changed, it goes again even if Google had refused it before.
          step.after = withBody({ ...joinValues(current, before, after) as MirrorRow, attempted: current.attempted, ...(changed ? { problem: null, blocked: 0 } : {}) }, body);
          break;
        }
        // Google has it by now: what changed goes to the event that is there.
        step.after = null;
        const push = changed ? creationEdits(changedCreation(was, then, true)) : undefined;
        if (!push) break;
        const row = entry(key[0] as string)?.after ?? await readRow(db, 'entries', key);
        if (!row || !ofGoogle(bodyOf(row))) throw new Refused(`${name} ${gone}`);
        const record = bodyOf<Entry>(row);
        const pending = record.googlePush;
        const googlePush: GooglePush = { ...pending, ...push, ...(push.fields || pending?.fields ? { fields: { ...pending?.fields, ...push.fields } } : {}) };
        const updated = withBody(row, { ...record, googlePush });
        const known = entry(key[0] as string);
        if (known) known.after = updated;
        else made.push({ table: 'entries', key, before: row, after: updated, current: row, fits: true });
        break;
      }
      case 'google_creations':
        if (after || current && current.confirmed !== before?.confirmed) throw new Refused(`${name} ${alreadySent}`);
        break;
      case 'calendars':
        if (!after) break;
        if (!current && before) throw new Refused(`A agenda ${name} não existe mais: foi excluída no computador.`);
        if (current) step.after = withBody(after, joinValues(bodyOf(current), before ? bodyOf(before) : {}, bodyOf(after)));
        break;
      case 'google_sources': case 'google_events': throw new Refused(`${name} ${elsewhere}`);
      case 'assistant_messages':
        if (!after) break;
        if (!before) throw new Refused('Uma mensagem do Assistente chegou repetida e ficou como está no computador.');
        // What was approved here is already in the agenda: approved there too, it would be in it twice.
        if (current && after && !decided(before) && decided(current) && decided(after)) throw new Refused('Esta proposta do Assistente já tinha sido decidida no computador, e ficou como está lá.');
        // Cleared on the computer, the conversation does not come back in pieces.
        step.after = current && withBody({ ...current, at: after.at }, joinValues(bodyOf(current), bodyOf(before), bodyOf(after)));
        break;
      case 'assistant_memory':
        if (after && (!current && before || current && Number(current.through_id) > Number(after.through_id))) step.after = current;
        break;
      case 'life_settings':
        if (current && after) step.after = withBody(after, joinValues(bodyOf(current), before ? bodyOf(before) : {}, bodyOf(after)));
        break;
      // What the phone says of an order that is no longer kept.
      case 'alarm_orders': step.after = current && after; break;
      // The last one is right.
      case 'assistant_costs': case 'review_progress': case 'decoration_removals':
    }
  }
  return made;
}

const order: SharedTable[] = ['calendars', 'google_sources', 'google_events', 'entries', 'google_creations', 'google_outbox', 'decoration_removals',
  'assistant_messages', 'assistant_memory', 'assistant_costs', 'review_progress', 'life_settings', 'alarm_orders'];

/** Makes a change of the phone, whole, or throws why it cannot be made. */
export async function makeAsked(db: Database, rows: AskedRow[]) {
  const steps: Step[] = [];
  for (const [table, key, before, after] of rows) {
    const current = await readRow(db, table, key);
    if (table === 'entries' && !current && !before && after && await isBooked(db, bodyOf(after))) throw new Refused(`${named([{ table, before, after }])} já estava na agenda, e não entrou de novo.`);
    steps.push({ table, key, before, after, current, fits: holds(current, before) || holds(current, after) });
  }
  try {
    const made = steps.every(({ fits }) => fits) ? steps : await join(db, steps);
    const of = (table: SharedTable) => made.filter(step => step.table === table);
    for (const table of order) for (const { key, after } of of(table)) if (after) await putRow(db, table, key, after);
    for (const table of [...order].reverse()) for (const { key, before, after } of of(table)) if (!after) {
      // The days kept apart from a series only the server knew of go with it.
      if (table === 'entries' && before && !ofGoogle(bodyOf(before))) await deleteLocalEntry(db, key[0] as string);
      await putRow(db, table, key, null);
    }
    await keepOne(db, of('calendars'));
  } catch (error) {
    if (error instanceof Refused) throw new Refused(error.message + together(steps));
    if (error instanceof Error && /constraint failed/i.test(error.message)) throw new Refused(`${named(steps)} ${steps.some(({ table, after }) => table === 'calendars' && !after)
      ? 'não foi excluída: tem compromissos novos no computador.' : gone}`);
    throw error;
  }
}

/** Only one agenda receives new commitments first, and only one receives Fora do escritório: the one just chosen. */
async function keepOne(db: Database, calendars: Step[]) {
  for (const flag of ['preferred', 'outOfOffice'] as const) {
    const chosen = calendars.find(({ before, after }) => after && bodyOf<Calendar>(after)[flag] && !(before && bodyOf<Calendar>(before)[flag]));
    if (chosen) await db.runAsync(`UPDATE calendars SET body = json_remove(body, '$.${flag}') WHERE id <> ? AND json_extract(body, '$.${flag}')`, chosen.key[0]);
  }
}
