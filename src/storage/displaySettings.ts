import { agendaViewSettings, defaultDisplaySettings, type DisplaySettings, withScreenFilters } from '../settings/displaySettings';
import { database, writeTransaction } from './connection';

export async function loadDisplaySettings(): Promise<DisplaySettings | undefined> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM display_settings WHERE id = 1');
  const saved = row ? JSON.parse(row.body) as DisplaySettings : undefined;
  // Before, hiding an agenda hid it on every screen; those agendas start hidden on each screen.
  const hidden = saved?.screens ? [] : (await db.getAllAsync<{ id: string }>("SELECT id FROM calendars WHERE json_extract(body, '$.visible') = 0")).map(item => item.id);
  if (!saved && !hidden.length) return;
  const { screens: _screens, ...base } = defaultDisplaySettings;
  const settings = withScreenFilters(saved ?? base as DisplaySettings, hidden);
  return { ...settings, agenda: agendaViewSettings(settings.agenda) };
}

export async function saveDisplaySettings(settings: DisplaySettings) {
  await writeTransaction(async transaction => {
    await transaction.runAsync('INSERT INTO display_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body', JSON.stringify(settings));
    // The screens keep their own filters now; an agenda is no longer hidden for all of them at once.
    await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.visible', json('true')) WHERE json_extract(body, '$.visible') = 0");
  });
}
