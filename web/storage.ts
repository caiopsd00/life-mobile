import type { Entry } from '../core/model';
import type { Overview } from '../core/storage/calendars';
import type { DisplaySettings } from '../core/settings/displaySettings';
import { read, readEntries } from './server';

/** Takes the place of `core/storage` in the page: the same reads, asked to the server, and nothing that writes. */
export const loadHome = () => read<{ overview: Overview; display?: DisplaySettings }>('overview');
export const loadEntriesBetween = (earliest: string, latest: string, _revision: number, timeline = false) => readEntries('between', earliest, latest, timeline);
export const loadTimelineCandidates = (latest: string) => readEntries('timeline', latest);
/** The commitments of the rings Android holds, and of the ones just turned off, come with the alarms: the list still names them. */
let keptIds: () => string[] = () => [];
export const keepAlarmEntries = (ids: () => string[]) => { keptIds = ids; };
export const loadAlarmEntries = () => readEntries('alarms', keptIds());
export const hasUnassignedEntries = (alarmsOnly: boolean) => read<boolean>('unassigned', alarmsOnly);
export async function loadEntryContext(id: string): Promise<{ entry?: Entry; parent?: Entry }> {
  const items = await readEntries('context', id);
  const entry = items.find(item => item.id === id);
  return { entry, parent: items.find(item => item.id === entry?.icalParentId) };
}
