import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import type { Entry } from '../core/model/index.ts';
import type { KeptEntry, ViewAnswer, ViewQuestion } from '../core/protocol/viewFormat.ts';
import * as db from '../core/storage/index.ts';

/** What the page on the computer reads of the database this process has open, with the Life's own code. It changes nothing. */

const marks = new WeakMap<Entry, string>();
function markOf(entry: Entry) {
  let mark = marks.get(entry);
  if (!mark) marks.set(entry, mark = createHash('sha1').update(JSON.stringify(entry)).digest('base64url').slice(0, 16));
  return mark;
}
const given = new Map<string, Entry>();
const kept = (entries: (Entry | undefined)[]) => entries.flatMap((entry): KeptEntry[] => {
  if (!entry) return [];
  given.set(entry.id, entry);
  return [[entry.id, markOf(entry)]];
});

const day = (value: unknown) => { if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) throw new Error('Dia inválido.'); return value; };
const id = (value: unknown) => { if (typeof value !== 'string' || value.length > 2000) throw new Error('Identificação inválida.'); return value; };

/** The commitments the page asks for with the alarms, besides the ones that will ring. */
let held: string[] = [];
db.keepAlarmEntries(() => held);

export async function answerRead({ read, args = [], bodies }: ViewQuestion): Promise<ViewAnswer> {
  if (bodies) return { bodies: bodies.flatMap(asked => { const entry = given.get(asked); return entry ? [[asked, markOf(entry), entry]] : []; }) };
  switch (read) {
    case 'overview': {
      const [overview, display] = await Promise.all([db.loadOverview(), db.loadDisplaySettings()]);
      return { value: { overview, display } };
    }
    case 'between': return { entries: kept(await db.loadEntriesBetween(day(args[0]), day(args[1]), (await db.loadOverview()).revision, args[2] === true)) };
    case 'timeline': return { entries: kept(await db.loadTimelineCandidates(day(args[0]))) };
    case 'alarms':
      held = (Array.isArray(args[0]) ? args[0] : []).map(id);
      return { entries: kept(await db.loadAlarmEntries(await db.loadOverview(), false, DateTime.local())) };
    case 'context': { const { entry, parent } = await db.loadEntryContext(id(args[0])); return { entries: kept([entry, parent]) }; }
    case 'unassigned': return { value: await db.hasUnassignedEntries(args[0] === true) };
    default: throw new Error('Leitura desconhecida.');
  }
}
