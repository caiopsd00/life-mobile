import { DateTime } from 'luxon';
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard, Pressable, View, useWindowDimensions } from 'react-native';
import type { AgendaStep, AgendaViewSettings } from '../../core/settings/displaySettings';
import { today, type Calendar, type Entry } from '../../core/model';
import { useTyped } from '../shared/useTyped';
import { Field, Icon, IconButton, Txt, s, useTheme } from '../ui';
import type { AgendaSelection } from './agendaSelection';
import { AgendaGrid } from './AgendaGrid';
import type { MoveEvent } from './useMoveFlow';
import { AgendaDatePicker } from './AgendaDatePicker';
import { AgendaList } from './AgendaList';
import type { AgendaDayCache } from './agendaView';

const pt = (date: DateTime) => date.setLocale('pt-BR');
type Props = { defaultGridCache: AgendaDayCache; calendars: Calendar[]; revision: number; day: string; /** Changes when the day turned and the view must go to it. */ turn: number; onDay: (day: string) => void; open: (entry: Entry, occurrence?: string, statusKey?: string) => void; /** Without these two, the Agenda only shows. */ add?: (day: string, time?: string) => void; move?: MoveEvent; selection: AgendaSelection; display: AgendaViewSettings; changeDisplay: (next: AgendaViewSettings) => void;
  /** An editor is open over the Agenda, which keeps its place underneath. */
  covered: boolean;
  /** The phone's back button inside the Agenda, while it has a search to close. */
  back: RefObject<(() => void) | undefined>;
  /** What a computer has in place of the fingers: the buttons that change the days and go through them. There the day also fills the window. */
  tools?: ReactNode };

export function Agenda({ defaultGridCache, calendars, revision, day, turn, onDay, open, add, move: moveEvent, selection, display, changeDisplay, covered, back, tools }: Props) {
  const t = useTheme();
  const [focusVersion, focusToday] = useState(0);
  const placed = `${focusVersion}:${turn}`;
  const [centered, setCentered] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const closePicker = useCallback(() => { Keyboard.dismiss(); setPickerOpen(false); }, []);
  // Open, the month picker would take the back button of the editor above.
  useEffect(() => { if (covered) closePicker(); }, [covered, closePicker]);
  const [searchOpen, setSearchOpen] = useState(false); const [query, setQuery] = useState('');
  const search = useTyped(query.trim());
  const closeSearch = useCallback(() => { setSearchOpen(false); setQuery(''); }, []);
  useEffect(() => {
    back.current = searchOpen ? closeSearch : undefined;
    return () => { back.current = undefined; };
  }, [back, searchOpen, closeSearch]);
  const { width } = useWindowDimensions();
  // A search always lists what it finds, from today: in the grid the results would have to be hunted down.
  const listed = searchOpen || display.view === 'list';
  const jumpTo = (date: string, center = false) => {
    closePicker();
    setCentered(center);
    onDay(date);
    focusToday(version => version + 1);
  };
  const showPeriod = useCallback((_from: string, _to: string, focused: string) => onDay(focused), [onDay]);
  const zoom = useCallback((next: { days: number; step: AgendaStep }) => changeDisplay({ ...display, ...next }), [display, changeDisplay]);
  const monthTitle = useMemo(() => pt(DateTime.fromISO(day)).toFormat('LLLL yyyy').replace(/^./, c => c.toUpperCase()), [day.slice(0, 7)]);
  return <View style={s.screen}>
    <View style={{ gap: 8, paddingLeft: 10, paddingRight: 8, paddingTop: 8, paddingBottom: 8 }}>
      <View style={[s.row, { gap: 0 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${monthTitle}. ${pickerOpen ? 'Recolher' : 'Abrir'} calendário mensal`}
          accessibilityState={{ expanded: pickerOpen }} onPress={() => {
            Keyboard.dismiss();
            setPickerOpen(open => !open);
          }} android_ripple={{ color: t.tint, borderless: false }}
          style={[s.row, { flex: 1, gap: 4, minHeight: 44, paddingHorizontal: 6, borderRadius: 12 }]}>
          <View style={{ flexShrink: 1 }}><Txt size={22} bold lines={1}>{monthTitle}</Txt></View>
          <Icon name={pickerOpen ? 'caret-up' : 'caret-down'} size={14} color={pickerOpen ? t.accent : t.muted} />
        </Pressable>
        {!listed && tools}
        <IconButton icon={searchOpen ? 'close' : 'search-outline'} label={searchOpen ? 'Fechar busca' : 'Buscar compromissos'}
          onPress={searchOpen ? closeSearch : () => setSearchOpen(true)} />
        <TodayButton onPress={() => { closeSearch(); jumpTo(today()); }} />
      </View>
      {pickerOpen && <View style={tools ? { width: '100%', maxWidth: 480 } : undefined}><AgendaDatePicker day={day} revision={revision} calendars={calendars} selection={selection} query={search}
        choose={date => { closeSearch(); jumpTo(date, true); }} close={closePicker} /></View>}
      {searchOpen && <Field label="Buscar na agenda" placeholder="Título, agenda, local ou descrição" value={query} onChangeText={setQuery} autoFocus />}
    </View>
    {listed ? <AgendaList key={searchOpen ? `search:${search}` : `list:${placed}`} start={searchOpen ? today() : day} revision={revision}
      calendars={calendars} selection={selection} query={searchOpen ? search : ''} color={t.accent} open={open} onTopDay={searchOpen ? undefined : onDay} />
      : <AgendaGrid key={placed} day={day} revision={revision} cache={defaultGridCache}
        dayCount={display.days} width={width} step={display.step} centered={centered} open={open} add={add} move={moveEvent} zoom={zoom} fill={!!tools}
        onVisiblePeriod={showPeriod} />}
  </View>;
}

/** Today's date inside a small calendar, as in calendar apps; it brings the view back to today. */
function TodayButton({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel="Ir para hoje" onPress={onPress} hitSlop={4}
    style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
    <View style={{ width: 26, height: 26, borderRadius: 7, borderWidth: 2, borderTopWidth: 5, borderColor: t.text, alignItems: 'center', justifyContent: 'center' }}>
      <Txt size={11} bold>{DateTime.local().day}</Txt>
    </View>
  </Pressable>;
}
