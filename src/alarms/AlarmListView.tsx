import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, FlatList, Pressable, SectionList, Switch, Text, View } from 'react-native';
import { passedAlarmJob, repeats, type Calendar, type Entry } from '../../core/model';
import { Card, ConfirmDialog, Icon, Txt, s, useTheme, type IconName } from '../ui';
import { plural, type AlarmActions } from '../../core/alarms/alarmActions';
import { alarms } from '../phone/alarms';
import {
  alarmCards, alarmDispatchKey, distinctAlarmCards, groupAlarmCards, snoozesBySource, upcomingRingCards, waitingRing, type AlarmCardState, type Snooze,
} from '../../core/alarms/alarmList';
import { isUrgent, type PanelAlarm, type PanelPlace, whyNotMove, withPanelAlarms } from '../../core/alarms/panelAlarms';
import { askRoutineAlarms, panelRings } from '../../core/alarms/routineAlarms';
import { seriesAlarms } from '../../core/alarms/alarmSeries';
import { dismissedCards, type Dismissal } from '../../core/alarms/dismissals';
import { BulkAlarmEdit } from './AlarmBulkEdit';
import { AlarmCard, type AlarmCardActions } from './AlarmCard';
import { ringMoment, waitLabel } from '../../core/alarms/alarmLabels';
import { readNextOnly, saveNextOnly } from './alarmListPreference';
import { nextSound, type QuietNow } from '../../core/alarms/quiet';
import { BulkMoveDialog, MoveAlarmDialog } from './MoveAlarm';
import { RingAgainDialog } from './RingAgain';

/**
 * The list draws the cards 20 at a time and stays 4 screens, about 20 cards, ahead of the one being read, so the next
 * ones are ready before the end is near. Those left far behind are put away.
 */
const cardBatch = 20;
const cardWindow = 9;
/**
 * The space after each row belongs to the row, never to the `gap` of the list: when the edge of what it keeps ready falls
 * between two rows, the list finds no row there and draws all of them at once.
 */
const rowSpace = 10;
/** "Só próximos" has no end: it builds this many rings more each time the end of the list comes near. */
const ringPage = 40;

export type AlarmTab = 'all' | 'groups' | 'dismissed';

/** A button of the bar of actions on the selected alarms, as the clock app shows it at the bottom. */
function BulkAction({ icon, label, disabled, danger, onPress }: { icon: IconName; label: string; disabled?: boolean; danger?: boolean; onPress: () => void }) {
  const t = useTheme();
  const color = disabled ? t.muted : danger ? t.danger : t.text;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    android_ripple={{ color: t.tint, borderless: true }} style={{ flex: 1, alignItems: 'center', gap: 3, paddingVertical: 8, opacity: disabled ? 0.5 : 1 }}>
    <Icon name={icon} size={22} color={color} />
    <Text style={{ color, fontSize: 11, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
  </Pressable>;
}

export function AlarmList({ entries, allEntries, calendars, tab, changeTab, openGroup, changeGroup, created, moved, open, openPanel, actions, quiet, queueRevision, report, onSelection, readOnly }: {
  entries: Entry[];
  /** Every alarm, also outside the screen filters: names the dismissed ones, gives the next alarm and fills "Só próximos". */
  allEntries: Entry[];
  calendars: Calendar[]; tab: AlarmTab; changeTab: (tab: AlarmTab) => void;
  openGroup?: string; changeGroup: (group?: string) => void;
  /** The source of an alarm just created: the list stays with it at the top until the user scrolls. */
  created?: string; moved: () => void;
  open: (entry: Entry, alarmId: string) => void;
  /** Opens the Air Domo panel, for an alarm of it. */
  openPanel?: (place: PanelPlace) => void;
  actions: AlarmActions;
  /** "Não perturbe" while it is on. */
  quiet?: QuietNow | null;
  /** Changes when Android's queue changed outside the list, as when a dismissal is undone. */
  queueRevision: number;
  report: (error: string) => void;
  /** Gives the way to clear the selection while alarms are selected, and nothing otherwise. */
  onSelection: (clear?: () => void) => void;
  /** The alarms can only be seen, or the ones of these commitments. */
  readOnly?: boolean | ((entry: Entry) => boolean);
}) {
  const onlyShown = (entry: Entry) => typeof readOnly === 'function' ? readOnly(entry) : !!readOnly;
  const t = useTheme(); const [sending, setSending] = useState<string>();
  const operation = useRef(false);
  const [toMove, setToMove] = useState<AlarmCardState>();
  // The switch moves at once, for the whole series; the saved value replaces it when the list reloads.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  useEffect(() => setOptimistic({}), [entries]);
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const readSnoozes = useCallback((): Snooze[] => {
    try { return alarms?.snoozes() ?? []; } catch { return []; }
  }, []);
  // Every waiting ring, several of one alarm included: "Só próximos" shows each; the cards, the next one of each alarm.
  const [waits, setWaits] = useState(readSnoozes);
  const snoozes = useMemo(() => snoozesBySource(waits), [waits]);
  // Keeps the same list while nothing changed, so the cards are not rebuilt on every tick.
  const setSnoozes = useCallback((next: Snooze[]) => setWaits(current =>
    current.length === next.length && next.every((snooze, index) => current[index].source === snooze.source && current[index].at === snooze.at) ? current : next), []);
  const readDispensed = useCallback(() => {
    try { return new Set((alarms?.dispensed() ?? []).map(({ source, at }) => alarmDispatchKey(source, at))); } catch { return new Set<string>(); }
  }, []);
  const [dispensed, setDispensed] = useState(readDispensed);
  const readDismissals = useCallback((): Dismissal[] => {
    try { return alarms?.dismissals() ?? []; } catch { return []; }
  }, []);
  const [dismissals, setDismissals] = useState(readDismissals);
  const readPanel = useCallback((): PanelAlarm[] => {
    try { return panelRings(); } catch { return []; }
  }, []);
  const [panel, setPanel] = useState(readPanel);
  const tick = useCallback(() => {
    const asked = readPanel();
    setPanel(current => JSON.stringify(current) === JSON.stringify(asked) ? current : asked);
    setMinute(Math.floor(Date.now() / 60_000));
    setSnoozes(readSnoozes());
    const next = readDispensed();
    setDispensed(current => current.size === next.size && [...next].every(key => current.has(key)) ? current : next);
    const recent = readDismissals();
    setDismissals(current => current.length === recent.length && current.every((item, index) =>
      item.dismissedAt === recent[index].dismissedAt && item.source === recent[index].source) ? current : recent);
  }, [readSnoozes, setSnoozes, readDispensed, readDismissals, readPanel]);
  useEffect(() => {
    const timer = setInterval(tick, 15_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    const focus = AppState.addEventListener('focus', tick);
    return () => { clearInterval(timer); listener.remove(); focus.remove(); };
  }, [tick]);
  useEffect(() => tick(), [entries, queueRevision, tick]);
  // The messages of the day are only known by the panel. Without it, the rest of the list goes on as it is.
  useEffect(() => {
    const ask = () => { if (AppState.currentState !== 'background') void askRoutineAlarms().then(changed => { if (changed) tick(); }, () => undefined); };
    ask();
    const timer = setInterval(ask, 60_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') ask(); });
    return () => { clearInterval(timer); listener.remove(); };
  }, [tick]);
  const run = async (source: string, job: () => Promise<void>, failure: string) => {
    if (operation.current) return;
    operation.current = true;
    setSending(source);
    try { await job(); } catch { report(failure); } finally { operation.current = false; setSending(undefined); }
  };
  const dismiss = (card: AlarmCardState) => run(card.source, () => actions.dismiss([card]).finally(tick), 'Não foi possível dispensar o despertador.');
  const stopSnooze = (card: AlarmCardState) => run(card.source, () => actions.stopSnooze(card).finally(tick), 'Não foi possível desativar a soneca.');
  const toggleAlarm = (card: AlarmCardState, active: boolean) => {
    if (operation.current) return;
    const alarm = alarmOf.get(card.source)!;
    setOptimistic(current => ({ ...current, [alarm]: active }));
    void run(card.source, () => actions.setActive([card], active).catch(error => {
      setOptimistic(current => { const { [alarm]: _, ...rest } = current; return rest; });
      throw error;
    }), 'Não foi possível alterar o despertador.');
  };

  const byId = useMemo(() => new Map(calendars.map(calendar => [calendar.id, calendar])), [calendars]);
  const now = useMemo(() => DateTime.fromMillis(minute * 60_000), [minute]);
  // "Só próximos": every alarm that will ring, the agenda's included and the screen filters ignored, in the order they
  // ring; kept between openings.
  const [nextOnly, setNextOnly] = useState(false);
  useEffect(() => { void readNextOnly().then(setNextOnly); }, []);
  const changeNextOnly = (next: boolean) => { setNextOnly(next); void saveNextOnly(next).catch(() => undefined); };
  const everyAlarm = tab === 'all' && nextOnly;
  const kept = useMemo(() => new Map(quiet?.kept.map(ring => [ring.source, ring])), [quiet]);
  const allCards = useMemo(() => withPanelAlarms(alarmCards(allEntries, now, snoozes, dispensed, kept), panel, now), [allEntries, now, snoozes, dispensed, kept, panel]);
  // What each card is of: in a series, one alarm for all its days, named by one of them.
  const alarmOf = useMemo(() => new Map(seriesAlarms(allCards).flatMap(group => group.map(card => [card.source, group[0].source]))), [allCards]);
  const isOn = (card: AlarmCardState) => optimistic[alarmOf.get(card.source)!] ?? card.active;
  const cards = useMemo(() => {
    if (everyAlarm) return allCards;
    const shown = new Set(entries.map(entry => entry.id));
    // The messages of the day, one for each day of each stay, are only in "Só próximos".
    return allCards.filter(card => card.panel ? !card.panel.routine : shown.has(card.entry.id));
  }, [everyAlarm, allCards, entries]);
  // One card per alarm: a repeated event's occurrences kept apart join their series.
  const listed = useMemo(() => distinctAlarmCards(cards), [cards]);
  const [ringCount, setRingCount] = useState(ringPage);
  useEffect(() => setRingCount(ringPage), [tab, nextOnly]);
  const dismissed = useMemo(() => dismissedCards(allEntries, dismissals, now), [allEntries, dismissals, now]);
  // The next alarm of every one, also those the screen filters hide, such as the agenda's.
  const upcoming = nextSound(allCards, quiet, isOn);
  const sections = useMemo(() => {
    if (!cards.length) return [];
    if (tab === 'all') {
      const data = nextOnly ? upcomingRingCards(cards, ringCount, now, isOn, dispensed, waits) : listed;
      return [{ key: 'all', title: '', count: data.length, data }];
    }
    return groupAlarmCards(listed).map(group => ({
      ...group, count: group.data.length, data: openGroup === group.key ? group.data : [],
    }));
  }, [cards, listed, tab, openGroup, nextOnly, optimistic, ringCount, now, dispensed, waits]);
  // Holding a card selects it; then a tap adds or removes others, as in the clock app.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<'delete' | 'move' | 'again' | 'edit'>();
  const clearSelection = useCallback(() => { setSelected(new Set()); setBulk(undefined); }, []);
  const selecting = selected.size > 0;
  const reportSelection = useRef(onSelection);
  reportSelection.current = onSelection;
  useEffect(() => { reportSelection.current(selecting ? clearSelection : undefined); }, [selecting, clearSelection]);
  useEffect(() => () => reportSelection.current(undefined), []);
  useEffect(() => clearSelection(), [tab, nextOnly, clearSelection]);
  const shownCards = useMemo(() => sections.flatMap(section => section.data), [sections]);
  const pickable = shownCards.filter(card => (!card.panel || !!alarms) && !(typeof readOnly === 'function' && readOnly(card.entry)));
  // Cards that left the list, after a change or a filter, leave the selection. A closed group keeps its selected cards.
  const chosen = useMemo(() => (everyAlarm ? shownCards : listed).filter(card => selected.has(card.key)), [everyAlarm, shownCards, listed, selected]);
  useEffect(() => { if (selecting && chosen.length !== selected.size) setSelected(new Set(chosen.map(card => card.key))); }, [chosen, selected, selecting]);
  const toggleSelected = (key: string) => setSelected(current => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  // The panel's alarms only go to another time: nothing else reaches them, as only the panel ends them.
  const own = useMemo(() => chosen.filter(card => !card.panel), [chosen]);
  // In "Só próximos" one alarm can be picked on several rings: what changes the alarm itself runs once for it.
  const chosenAlarms = useMemo(() => [...new Map(own.map(card => [alarmOf.get(card.source), card])).values()], [own, alarmOf]);
  const everyDay = (some: AlarmCardState[]) => {
    const names = new Set(some.map(card => alarmOf.get(card.source)));
    return allCards.filter(card => names.has(alarmOf.get(card.source)));
  };
  const anyOn = own.some(isOn);
  // One that "Não perturbe" keeps is only dismissed, and on the phone, which has it.
  const soon = own.filter(card => isOn(card) && (card.kept === undefined ? waitingRing(card) !== undefined : !!alarms?.endQuiet));
  const movable = chosen.filter(card => isOn(card) && card.kept === undefined && waitingRing(card) !== undefined);
  // Those whose time already passed today can ring once more; one that already waits has "Deslocar".
  const passed = useMemo(() => alarms ? chosenAlarms.filter(card => card.snoozedUntil === undefined && card.kept === undefined && passedAlarmJob(card.entry, card.alarm, now)) : [], [chosenAlarms, now]);
  const runBulk = async (job: () => Promise<void>, failure: string) => {
    if (operation.current) return;
    operation.current = true;
    setSending('bulk');
    try { await job(); clearSelection(); } catch { report(failure); } finally { operation.current = false; setSending(undefined); tick(); }
  };
  const dismissChosen = () => void runBulk(() => actions.dismiss(soon, own.filter(card => !isOn(card)).length), 'Não foi possível dispensar os despertadores.');
  const switchChosen = () => void runBulk(() => actions.setActive(chosenAlarms, !anyOn), 'Não foi possível alterar os despertadores.');
  // The cards keep one object of actions, always pointing to the current ones: a change draws again only the cards it touches.
  const current = useRef<AlarmCardActions>(undefined);
  current.current = {
    open: card => card.panel ? openPanel?.(card.panel.place) : open(card.entry, card.alarm.id), select: card => toggleSelected(card.key), move: setToMove,
    dismiss: card => void dismiss(card), stopSnooze: card => void stopSnooze(card), toggle: toggleAlarm,
    remove: card => run(card.source, () => actions.remove([card]), 'Não foi possível excluir o despertador.'),
  };
  const act = useMemo<AlarmCardActions>(() => ({
    open: card => current.current!.open(card), select: card => current.current!.select(card), move: card => current.current!.move(card),
    dismiss: card => current.current!.dismiss(card), stopSnooze: card => current.current!.stopSnooze(card),
    toggle: (card, active) => current.current!.toggle(card, active), remove: card => current.current!.remove(card),
  }), []);
  const list = useRef<SectionList<AlarmCardState, (typeof sections)[number]>>(null);
  const createdIndex = tab === 'all' && created ? shownCards.findIndex(card => card.source === created) : -1;
  const attempts = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The section header counts as the first row.
  const showAtTop = (index: number) => list.current?.scrollToLocation({ sectionIndex: 0, itemIndex: index + 1, viewOffset: 10, animated: false });
  useEffect(() => {
    if (createdIndex < 0) return;
    attempts.current = 0;
    const frame = requestAnimationFrame(() => showAtTop(createdIndex));
    return () => { cancelAnimationFrame(frame); clearTimeout(retry.current); };
  }, [createdIndex, created]);
  return <>
    {selecting ? <View style={[s.row, { minHeight: 63, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: t.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Cancelar a seleção" onPress={clearSelection} hitSlop={6} style={{ padding: 10 }}>
        <Icon name="close" size={22} color={t.text} />
      </Pressable>
      <View style={s.screen}><Txt bold size={17}>{plural(selected.size, 'selecionado', 'selecionados')}</Txt></View>
      <Pressable accessibilityRole="button" accessibilityLabel={selected.size === pickable.length ? 'Desmarcar todos' : 'Selecionar todos'}
        onPress={() => setSelected(selected.size === pickable.length ? new Set() : new Set(pickable.map(card => card.key)))}
        style={[s.row, { gap: 6, padding: 10 }]}>
        <Icon name={selected.size === pickable.length ? 'checkbox' : 'square-outline'} size={20} color={t.accent} />
        <Txt bold size={13}>Todos</Txt>
      </Pressable>
    </View> : <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.border }]}>
      {([{ key: 'all', label: 'Todos' }, { key: 'groups', label: 'Grupos' }, { key: 'dismissed', label: 'Desativados' }] as const).map(({ key, label }) => (
        <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: tab === key }} onPress={() => changeTab(key)}
          style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: tab === key ? t.primary : t.alt }}>
          <Txt bold size={13} color={tab === key ? t.onPrimary : undefined}>{label}</Txt>
        </Pressable>
      ))}
    </View>}
    {tab === 'dismissed' ? <FlatList style={s.screen} data={dismissed} keyExtractor={item => item.key}
      contentContainerStyle={[s.body, { paddingBottom: 96, gap: 0 }]} initialNumToRender={10}
      ListHeaderComponent={<View style={{ gap: 2, paddingHorizontal: 4, paddingBottom: 4 + rowSpace }}>
        <Txt size={22} bold header>Desativados recentes</Txt>
        <Txt muted>Cada desativação nova apaga as que têm mais de 12 horas.</Txt>
        {!alarms && <Txt muted>O histórico de desativados requer o APK do Life.</Txt>}
      </View>}
      ListEmptyComponent={<Card><Txt bold>Nenhum despertador desativado</Txt>
        <Txt muted>Os despertadores que você desativar tocando, em soneca ou antes de tocar aparecem aqui.</Txt></Card>}
      renderItem={({ item }) => {
        const { entry, alarm } = item;
        const color = entry?.color || (entry?.calendarId ? byId.get(entry.calendarId)?.color : undefined) || t.accent;
        return <Pressable accessibilityRole={entry ? 'button' : undefined} disabled={!entry || !alarm}
          accessibilityLabel={`${item.title}. Desativado ${item.when}. ${item.detail}.${entry && !onlyShown(entry) ? ' Toque para editar.' : ''}`}
          onPress={() => entry && alarm && open(entry, alarm.id)} android_ripple={{ color: `${color}55` }}
          style={[s.row, { marginBottom: rowSpace, gap: 12, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
          <Icon name="alarm-outline" size={20} color={color} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Txt bold lines={2} color={entry ? undefined : t.muted}>{item.title}</Txt>
            <Txt muted size={12}>{item.detail}</Txt>
          </View>
          <View style={{ alignItems: 'flex-end', flexShrink: 0 }}><Txt bold size={16}>{item.when}</Txt></View>
        </Pressable>;
      }} /> : <SectionList ref={list} style={s.screen} sections={sections} onScrollBeginDrag={moved}
      onScrollToIndexFailed={({ averageItemLength, index }) => {
        // Cards have no fixed height: get closer, let the list measure them and try again.
        if (attempts.current++ >= 20) return;
        list.current?.getScrollResponder()?.scrollTo({ y: averageItemLength * index, animated: false });
        retry.current = setTimeout(() => showAtTop(index - 1), 60);
      }}
       keyExtractor={card => card.key} extraData={[optimistic, sending, selected]}
      onEndReachedThreshold={1.5} onEndReached={() => { if (everyAlarm && shownCards.length >= ringCount) setRingCount(count => count + ringPage); }}
      stickySectionHeadersEnabled={false} renderSectionHeader={({ section }) => section.title ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${section.title}, ${section.count} ${section.count === 1 ? 'despertador' : 'despertadores'}`}
          accessibilityState={{ expanded: section.key === openGroup }}
          onPress={() => changeGroup(section.key === openGroup ? undefined : section.key)}
          android_ripple={{ color: t.tint }}
          style={[s.row, { marginVertical: rowSpace, minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderColor: t.border,
            backgroundColor: t.surface, borderRadius: 14, overflow: 'hidden' }]}>
          <Icon name={section.key === openGroup ? 'folder-open-outline' : 'folder-outline'} size={18} color={t.accent} />
          <View style={s.screen}><Txt bold size={16}>{section.title}</Txt></View>
          <Txt muted size={12}>{section.count}</Txt>
          <Icon name={section.key === openGroup ? 'chevron-up' : 'chevron-down'} color={t.muted} size={17} />
        </Pressable>
      ) : null}
    contentContainerStyle={[s.body, { paddingBottom: 96, gap: 0 }]} initialNumToRender={8} maxToRenderPerBatch={cardBatch} windowSize={cardWindow}
    ListHeaderComponent={<View style={[s.row, { gap: 12, paddingHorizontal: 4, paddingBottom: tab === 'all' ? 4 + 2 * rowSpace : 4 }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt size={22} bold header>{upcoming === undefined ? 'Nenhum despertador ligado' : upcoming === 'never' ? 'Nada toca até você desligar o Não perturbe' : `Próximo alarme ${waitLabel(Math.ceil((upcoming - Date.now()) / 60_000))}`}</Txt>
        {typeof upcoming === 'number' && <Txt muted>{ringMoment(DateTime.fromMillis(upcoming), now)}</Txt>}
        {!alarms && <Txt muted>O disparo nativo requer o APK do Life.</Txt>}
      </View>
      {tab === 'all' && (nextOnly || allCards.length > 0) && <Pressable accessibilityRole="switch" accessibilityState={{ checked: nextOnly }}
        accessibilityLabel="Só próximos: mostrar todos os despertadores que vão tocar, inclusive os da agenda e fora dos filtros, na ordem em que tocam"
        onPress={() => changeNextOnly(!nextOnly)} hitSlop={8} style={{ alignItems: 'center', gap: 2 }}>
        <Switch value={nextOnly} onValueChange={changeNextOnly} importantForAccessibility="no-hide-descendants"
          trackColor={{ true: t.primary, false: t.border }} thumbColor={nextOnly ? t.switchThumb : undefined} />
        <Txt size={12} bold color={nextOnly ? t.text : t.muted}>Só próximos</Txt>
      </Pressable>}
    </View>}
    ListEmptyComponent={tab === 'all' && nextOnly && cards.length > 0
      ? <Card><Txt bold>Nenhum despertador vai tocar</Txt><Txt muted>Ligue um despertador ou desligue Só próximos para ver todos.</Txt></Card>
      : <Card><Txt bold>Nenhum despertador nos filtros atuais</Txt><Txt muted>{readOnly === true ? 'Escolha outras agendas nas configurações.' : 'Toque em Novo despertador ou escolha outras agendas nas configurações.'}</Txt></Card>}
    renderItem={({ item: card }) => <View style={{ paddingBottom: rowSpace }}>
      <AlarmCard card={card} calendar={card.entry.calendarId === null ? undefined : byId.get(card.entry.calendarId)} on={isOn(card)}
        busy={sending === card.source} locked={!!sending} selecting={selecting} picked={selected.has(card.key)} now={now} quiet={quiet} act={act} readOnly={onlyShown(card.entry)} />
    </View>} />}
    {selecting && tab !== 'dismissed' && <View style={{ flexDirection: 'row', paddingHorizontal: 6, borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      {!!alarms && <BulkAction icon="time-outline" label="Deslocar" disabled={!movable.length || !!sending} onPress={() => setBulk('move')} />}
      {passed.length > 0 && <BulkAction icon="refresh-outline" label="Reativar hoje" disabled={!!sending} onPress={() => setBulk('again')} />}
      <BulkAction icon="alarm-outline" label="Dispensar" disabled={!soon.length || !!sending} onPress={dismissChosen} />
      <BulkAction icon={own.length && !anyOn ? 'power' : 'power-outline'} label={own.length && !anyOn ? 'Ativar' : 'Desativar'} disabled={!own.length || !!sending} onPress={switchChosen} />
      <BulkAction icon="create-outline" label="Editar" disabled={!own.length || !!sending} onPress={() => setBulk('edit')} />
      <BulkAction icon="trash-outline" label="Excluir" danger disabled={!own.length || !!sending} onPress={() => setBulk('delete')} />
    </View>}
    {bulk === 'delete' && <ConfirmDialog title={`Excluir ${plural(chosenAlarms.length, 'despertador', 'despertadores')}?`}
      description={(chosenAlarms.length === 1 ? `${chosenAlarms[0].title} sai da lista. Você pode desfazer logo em seguida.`
        : `${chosenAlarms.slice(0, 3).map(card => card.title).join(', ')}${chosenAlarms.length > 3 ? ` e mais ${chosenAlarms.length - 3}` : ''} saem da lista. Você pode desfazer logo em seguida.`)
        + (chosenAlarms.some(card => card.entry.icalParentId || repeats(card.entry) && card.entry.kind !== 'alarm') ? ' Numa série, sai de todos os dias.' : '')}
      confirmLabel="Excluir" danger icon="trash-outline" close={() => setBulk(undefined)}
      confirm={() => void runBulk(() => actions.remove(chosenAlarms), 'Não foi possível excluir os despertadores.')} />}
    {bulk === 'move' && movable.length > 0 && <BulkMoveDialog cards={movable} total={chosen.length} close={() => setBulk(undefined)}
      apply={async moves => { await actions.move(moves); clearSelection(); }} />}
    {bulk === 'again' && passed.length > 0 && <RingAgainDialog passed={passed} total={chosenAlarms.length} close={() => setBulk(undefined)}
      apply={async (cards, at) => { await actions.ringAgain(cards, at); clearSelection(); }} />}
    {bulk === 'edit' && <BulkAlarmEdit cards={chosenAlarms} days={everyDay(chosenAlarms)} close={() => setBulk(undefined)}
      save={change => runBulk(() => actions.edit(chosenAlarms, change), 'Não foi possível alterar os despertadores.')} />}
    {toMove && <MoveAlarmDialog title={toMove.title} source={toMove.source} at={(toMove.snoozedUntil ?? toMove.nextAt)!}
      waiting={toMove.snoozedUntil !== undefined} postponedFrom={toMove.postponedFrom} urgent={isUrgent(toMove)} routine={toMove.panel?.routine} whyNot={(to, now) => whyNotMove(toMove, to, now)} apply={actions.move}
      undo={() => actions.undoMove(toMove.source, toMove.snoozedUntil!, toMove.postponedFrom!).finally(tick)} close={() => setToMove(undefined)} />}
  </>;
}
