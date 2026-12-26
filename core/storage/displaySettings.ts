import type { CreationDefaults } from '../model';
import { joinValues, sameValue } from '../model/joinEdits';
import { creationDefaults } from '../settings/creationDefaults';
import { agendaViewSettings, defaultDisplaySettings, type DisplaySettings, withScreenFilters } from '../settings/displaySettings';
import type { Database } from './database';
import { database, writeTransaction } from './connection';

/** What new commitments and alarms start with, the same in every device. A phone with an older Life still says it along with its screens. */
export async function savedDefaults(db: Database): Promise<CreationDefaults | undefined> {
  const row = await db.getFirstAsync<{ body: string | null }>(`SELECT coalesce((SELECT json_extract(body, '$.defaults') FROM display_settings WHERE id = 1),
    (SELECT body FROM life_settings WHERE id = 'defaults')) AS body`);
  return row?.body ? JSON.parse(row.body) as CreationDefaults : undefined;
}

export async function loadDisplaySettings(): Promise<DisplaySettings | undefined> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM display_settings WHERE id = 1');
  const defaults = await savedDefaults(db);
  const saved = row ? { ...JSON.parse(row.body) as DisplaySettings, ...defaults && { defaults } } : undefined;
  // Before, hiding an agenda hid it on every screen; those agendas start hidden on each screen.
  const hidden = saved?.screens ? [] : (await db.getAllAsync<{ id: string }>("SELECT id FROM calendars WHERE json_extract(body, '$.visible') = 0")).map(item => item.id);
  if (!saved && !hidden.length && !defaults) return;
  const { screens: _screens, ...base } = defaultDisplaySettings;
  const settings = withScreenFilters(saved ?? { ...base as DisplaySettings, ...defaults && { defaults } }, hidden);
  return { ...settings, agenda: agendaViewSettings(settings.agenda) };
}

/** Changes a part of the saved settings. The screen may be showing the default because it could not read them: only what is saved can be the base. */
export async function changeDisplaySettings(change: (current: DisplaySettings) => DisplaySettings) {
  await saveDisplaySettings(change(await loadDisplaySettings() ?? defaultDisplaySettings));
}

const writeDefaults = (db: Database, defaults: CreationDefaults) => db.runAsync(`INSERT INTO life_settings VALUES ('defaults', ?)
  ON CONFLICT(id) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`, JSON.stringify(defaults));
export const saveDefaults = (defaults: CreationDefaults) => writeTransaction(async db => { await writeDefaults(db, defaults); });

/** Each choice by itself, over what is saved now. */
function joinDefaults(saved: CreationDefaults | undefined, shown: CreationDefaults | undefined, chosen: CreationDefaults) {
  if (sameValue(chosen, shown)) return saved;
  const [now, was] = [creationDefaults(saved), creationDefaults(shown)];
  return creationDefaults({ alarm: joinValues(now.alarm, was.alarm, chosen.alarm), event: joinValues(now.event, was.event, chosen.event) });
}

/**
 * How this device shows the screens stays in it; what new commitments start with is the same in every one, and only what is not as it
 * was `shown` is written: another device may have changed the rest since. Gives what they start with now.
 */
export async function saveDisplaySettings({ defaults, ...own }: DisplaySettings, shown?: DisplaySettings): Promise<CreationDefaults | undefined> {
  return writeTransaction(async transaction => {
    const saved = await savedDefaults(transaction);
    const chosen = defaults && shown ? joinDefaults(saved, shown.defaults, defaults) : defaults;
    await transaction.runAsync('INSERT INTO display_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body', JSON.stringify(own));
    if (chosen) await writeDefaults(transaction, chosen);
    // The screens keep their own filters now; an agenda is no longer hidden for all of them at once.
    await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.visible', json('true')) WHERE json_extract(body, '$.visible') = 0");
    return chosen ?? saved;
  });
}
