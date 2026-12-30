import { lazy, useState } from 'react';
import { View } from 'react-native';
import { CalendarList } from '../calendars/CalendarList';
import type { Calendar } from '../../core/model';
import * as db from '../../core/storage';
import { Chip, s } from '../ui';

const GoogleCalendarSync = lazy(() => import('../calendars/GoogleCalendarSync').then(module => ({ default: module.GoogleCalendarSync })));
const ImportCalendars = lazy(() => import('../calendars/ImportCalendars').then(module => ({ default: module.ImportCalendars })));

const tabs = [
  { id: 'list', label: 'Todas' },
  { id: 'import', label: 'Importar' },
  { id: 'google', label: 'Google Agenda' },
] as const;
export type CalendarTab = (typeof tabs)[number]['id'];
/** The import works but is hidden for now, at the user's request: to show it again, take it out of here. */
const hiddenTabs: CalendarTab[] = ['import'];

export function CalendarsPage({ tab, changeTab, calendars, open, add, write, refresh, googleRevision, openServer }: {
  tab: CalendarTab; changeTab: (tab: CalendarTab) => void; calendars: Calendar[]; open: (calendar: Calendar) => void; add: () => void;
  write: (job: () => Promise<unknown>) => Promise<void>; refresh: () => void; googleRevision: number; openServer: () => void;
}) {
  // An import in progress keeps its files while the other tabs are visited.
  const [importOpened, setImportOpened] = useState(false);
  const shown = (id: CalendarTab) => ({ flex: 1, display: tab === id ? 'flex' : 'none' } as const);
  return <View style={s.screen}>
    <View style={[s.row, { gap: 8, paddingHorizontal: 16, paddingTop: 12 }]}>
      {tabs.filter(({ id }) => !hiddenTabs.includes(id)).map(({ id, label }) => <Chip key={id} text={label} selected={tab === id}
        onPress={() => { if (id === 'import') setImportOpened(true); changeTab(id); }} />)}
    </View>
    <View style={shown('list')}>
      <CalendarList calendars={calendars} open={open} add={add} connectGoogle={() => changeTab('google')}
        reorder={ids => write(() => db.saveCalendarOrder(ids))} choosePreferred={id => write(() => db.savePreferredCalendar(id))} />
    </View>
    <View style={shown('import')}>
      {importOpened && <ImportCalendars viewCalendars={() => changeTab('list')} save={async calendars => {
        const result = await db.importCalendars(calendars);
        refresh();
        return result;
      }} />}
    </View>
    <View style={shown('google')}>{tab === 'google' && <GoogleCalendarSync revision={googleRevision} updated={refresh} openServer={openServer} />}</View>
  </View>;
}
