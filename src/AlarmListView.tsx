import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, FlatList, PanResponder, Pressable, SectionList, Switch, Text, Vibration, View } from 'react-native';
import { alarms } from './alarms';
import { alarmCards, alarmDispatchKey, dismissedCards, groupAlarmCards, handledSoon, nextRingCards, snoozesBySource, type AlarmCardState, type Dismissal, type Snooze } from './alarmList';
import { BulkAlarmEdit } from './AlarmBulkEdit';
import { nextRingLabel, waitLabel } from './alarmLabels';
import { readNextOnly, saveNextOnly } from './alarmListPreference';
import { alarmDuration } from './AlarmSettings';
import type { Calendar, Entry, EventAlarm } from './model';
import { BulkPostponeDialog, PostponeDialog } from './PostponeAlarm';
import { Card, ConfirmDialog, Icon, Txt, s, useTheme, type IconName } from './ui';

function SwipeAlarm({ disabled, remove, children }: { disabled: boolean; remove: () => Promise<void>; children: ReactNode }) {
  const t = useTheme();
  const width = useRef(300);
  const offset = useRef(new Animated.Value(0)).current;
  const latest = useRef({ disabled, remove });
  latest.current = { disabled, remove };
  const committing = useRef(false);
  const [dragging, setDragging] = useState(false);
  const reset = () => Animated.spring(offset, { toValue: 0, useNativeDriver: true, overshootClamping: true }).start(() => setDragging(false));
  const gesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) =>
      !latest.current.disabled && !committing.current && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5,
    onPanResponderGrant: () => setDragging(true),
    onPanResponderMove: (_, { dx }) => offset.setValue(dx),
    onPanResponderTerminate: reset,
    onPanResponderRelease: (_, { dx }) => {
      if (Math.abs(dx) < Math.min(120, width.current * 0.34) || latest.current.disabled) { reset(); return; }
      committing.current = true;
      Animated.timing(offset, { toValue: Math.sign(dx) * width.current, duration: 150, useNativeDriver: true }).start(({ finished }) => {
        if (!finished) { committing.current = false; reset(); return; }
        void latest.current.remove().finally(() => {
          committing.current = false;
          reset();
        });
      });
    },
  }), [offset]);
  return <View onLayout={event => { width.current = event.nativeEvent.layout.width; }}
    style={{ borderRadius: 24, overflow: 'hidden', backgroundColor: dragging ? t.danger : t.background }}>
    {dragging && <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 24, right: 24,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Icon name="trash-outline" size={24} color={t.background} /><Icon name="trash-outline" size={24} color={t.background} />
    </View>}
    <Animated.View {...gesture.panHandlers} style={{ backgroundColor: t.background, transform: [{ translateX: offset }] }}>
      {children}
    </Animated.View>
  </View>;
}

/** A text action on the header line of a card, as tall to the touch as a button. */
function CardAction({ text, label, disabled, onPress }: { text: string; label: string; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    hitSlop={{ top: 15, bottom: 15, left: 5, right: 5 }}><Txt size={13} bold color={t.text}>{text}</Txt></Pressable>;
}

export type AlarmTab = 'all' | 'groups' | 'dismissed';

/** A button of the bar of actions on the selected alarms, as the clock app shows it at the bottom. */
function BulkAction({ icon, label, disabled, danger, onPress }: { icon: IconName; label: string; disabled?: boolean; danger?: boolean; onPress: () => void }) {
  const t = useTheme();
  const color = disabled ? t.muted : danger ? t.danger : t.text;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    android_ripple={{ color: t.tint, borderless: true }} style={{ flex: 1, alignItems: 'center', gap: 3, paddingVertical: 8, opacity: disabled ? 0.5 : 1 }}>
    <Icon name={icon} size={22} color={color} />
    <Txt size={11} bold color={color}>{label}</Txt>
  </Pressable>;
}

export function AlarmList({ entries, allEntries, calendars, tab, changeTab, openGroup, changeGroup, created, moved, open, setActive, dismiss, undoPostpone, remove, report,
  removeMany, setActiveMany, dismissMany, editMany, notify, onSelection }: {
  entries: Entry[];
  /** Every alarm, also outside the screen filters: names the dismissed ones, gives the next alarm and fills "Só próximos". */
  allEntries: Entry[];
  calendars: Calendar[]; tab: AlarmTab; changeTab: (tab: AlarmTab) => void;
  openGroup?: string; changeGroup: (group?: string) => void;
  /** The source of an alarm just created: the list stays with it at the top until the user scrolls. */
  created?: string; moved: () => void;
  remove: (card: AlarmCardState) => Promise<void>; open: (entry: Entry, alarmId: string) => void;
  setActive: (entry: Entry, alarm: EventAlarm, active: boolean) => Promise<void>;
  /** Skips the next ring of an upcoming alarm. */
  dismiss: (card: AlarmCardState) => Promise<void>;
  /** Cancels a postponed ring; the alarm goes back to its own time when it is still ahead. */
  undoPostpone: (source: string) => Promise<void>;
  report: (error: string) => void;
  /** The same actions on several alarms at once; alarms of one commitment change together. */
  removeMany: (cards: AlarmCardState[]) => Promise<void>;
  setActiveMany: (cards: AlarmCardState[], active: boolean) => Promise<void>;
  dismissMany: (cards: AlarmCardState[]) => Promise<void>;
  editMany: (cards: AlarmCardState[], change: (entry: Entry, alarm: EventAlarm) => Entry) => Promise<void>;
  notify: (text: string) => void;
  /** Gives the way to clear the selection while alarms are selected, and nothing otherwise. */
  onSelection: (clear?: () => void) => void;
}) {
  const t = useTheme(); const [sending, setSending] = useState<string>();
  const operation = useRef(false);
  const [snoozeToStop, setSnoozeToStop] = useState<AlarmCardState>();
  const [toPostpone, setToPostpone] = useState<AlarmCardState>();
  // The switch moves at once; the saved value replaces it when the list reloads.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  useEffect(() => setOptimistic({}), [entries]);
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const readSnoozes = useCallback(() => {
    try { return snoozesBySource(alarms?.snoozes?.() ?? []); } catch { return new Map<string, Snooze>(); }
  }, []);
  const [snoozes, setSnoozesState] = useState(readSnoozes);
  // Keeps the same map while nothing changed, so the cards are not rebuilt on every tick.
  const setSnoozes = useCallback((next: Map<string, Snooze>) => setSnoozesState(current =>
    current.size === next.size && [...next].every(([source, snooze]) => current.get(source)?.at === snooze.at) ? current : next), []);
  const readDispensed = useCallback(() => {
    try { return new Set((alarms?.dispensed?.() ?? []).map(({ source, at }) => alarmDispatchKey(source, at))); } catch { return new Set<string>(); }
  }, []);
  const [dispensed, setDispensed] = useState(readDispensed);
  const readDismissals = useCallback((): Dismissal[] => {
    try { return alarms?.dismissals?.() ?? []; } catch { return []; }
  }, []);
  const [dismissals, setDismissals] = useState(readDismissals);
  const tick = useCallback(() => {
    setMinute(Math.floor(Date.now() / 60_000));
    setSnoozes(readSnoozes());
    const next = readDispensed();
    setDispensed(current => current.size === next.size && [...next].every(key => current.has(key)) ? current : next);
    const recent = readDismissals();
    setDismissals(current => current.length === recent.length && current.every((item, index) =>
      item.dismissedAt === recent[index].dismissedAt && item.source === recent[index].source) ? current : recent);
  }, [readSnoozes, setSnoozes, readDispensed, readDismissals]);
  useEffect(() => {
    const timer = setInterval(tick, 15_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    const focus = AppState.addEventListener('focus', tick);
    return () => { clearInterval(timer); listener.remove(); focus.remove(); };
  }, [tick]);
  useEffect(() => tick(), [entries, tick]);
  const run = async (source: string, job: () => Promise<void>, failure: string) => {
    if (operation.current) return;
    operation.current = true;
    setSending(source);
    try { await job(); } catch { report(failure); } finally { operation.current = false; setSending(undefined); }
  };
  const stopSnooze = ({ source, snoozedUntil }: AlarmCardState, failure: string) => run(source, async () => {
    await alarms?.dismissAlarm?.(source, snoozedUntil!);
    tick();
  }, failure);
  const toggleAlarm = (card: AlarmCardState, active: boolean) => {
    if (operation.current) return;
    setOptimistic(current => ({ ...current, [card.source]: active }));
    void run(card.source, () => setActive(card.entry, card.alarm, active).catch(error => {
      setOptimistic(current => { const { [card.source]: _, ...rest } = current; return rest; });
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
  const allCards = useMemo(() => alarmCards(allEntries, now, snoozes, dispensed), [allEntries, now, snoozes, dispensed]);
  const cards = useMemo(() => {
    if (everyAlarm) return allCards;
    const shown = new Set(entries.map(entry => entry.id));
    return allCards.filter(card => shown.has(card.entry.id));
  }, [everyAlarm, allCards, entries]);
  const dismissed = useMemo(() => dismissedCards(allEntries, dismissals, now), [allEntries, dismissals, now]);
  // The next alarm of every one, also those the screen filters hide, such as the agenda's.
  const upcoming = allCards.reduce<number | undefined>((first, card) => {
    if (!(optimistic[card.source] ?? card.active)) return first;
    const at = card.snoozedUntil ?? card.nextAt;
    return at === undefined || first !== undefined && first <= at ? first : at;
  }, undefined);
  const sections = useMemo(() => {
    if (!cards.length) return [];
    if (tab === 'all') {
      const data = nextOnly ? nextRingCards(cards, card => optimistic[card.source] ?? card.active) : cards;
      return [{ key: 'all', title: '', count: data.length, data }];
    }
    return groupAlarmCards(cards).map(group => ({
      ...group, count: group.data.length, data: openGroup === group.key ? group.data : [],
    }));
  }, [cards, tab, openGroup, nextOnly, optimistic]);
  // Holding a card selects it; then a tap adds or removes others, as in the clock app.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<'delete' | 'postpone' | 'edit'>();
  const clearSelection = useCallback(() => { setSelected(new Set()); setBulk(undefined); }, []);
  const selecting = selected.size > 0;
  const reportSelection = useRef(onSelection);
  reportSelection.current = onSelection;
  useEffect(() => { reportSelection.current(selecting ? clearSelection : undefined); }, [selecting, clearSelection]);
  useEffect(() => () => reportSelection.current(undefined), []);
  useEffect(() => clearSelection(), [tab, nextOnly, clearSelection]);
  const shownCards = useMemo(() => sections.flatMap(section => section.data), [sections]);
  // Cards that left the list, after a change or a filter, leave the selection.
  const chosen = useMemo(() => cards.filter(card => selected.has(card.source)), [cards, selected]);
  useEffect(() => { if (selecting && chosen.length !== selected.size) setSelected(new Set(chosen.map(card => card.source))); }, [chosen, selected, selecting]);
  const toggleSelected = (source: string) => setSelected(current => {
    const next = new Set(current);
    if (!next.delete(source)) next.add(source);
    return next;
  });
  const isOn = (card: AlarmCardState) => optimistic[card.source] ?? card.active;
  const anyOn = chosen.some(isOn);
  const soon = chosen.filter(card => handledSoon(card, isOn(card)));
  const runBulk = async (job: () => Promise<void>, failure: string) => {
    if (operation.current) return;
    operation.current = true;
    setSending('bulk');
    try { await job(); clearSelection(); } catch { report(failure); } finally { operation.current = false; setSending(undefined); tick(); }
  };
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const dismissChosen = () => void runBulk(async () => {
    const snoozed = soon.filter(card => card.snoozedUntil !== undefined);
    const upcomingCards = soon.filter(card => card.snoozedUntil === undefined);
    for (const card of snoozed) await alarms?.dismissAlarm?.(card.source, card.snoozedUntil!);
    if (upcomingCards.length) await dismissMany(upcomingCards);
    const left = chosen.length - soon.length;
    notify(`${plural(soon.length, 'despertador dispensado', 'despertadores dispensados')}${left ? ` · ${plural(left, 'não toca', 'não tocam')} nas próximas 12 horas` : ''}`);
  }, 'Não foi possível dispensar os despertadores.');
  const switchChosen = () => void runBulk(async () => {
    await setActiveMany(chosen, !anyOn);
    notify(plural(chosen.length, anyOn ? 'despertador desativado' : 'despertador ativado', anyOn ? 'despertadores desativados' : 'despertadores ativados'));
  }, 'Não foi possível alterar os despertadores.');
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
      <Pressable accessibilityRole="button" accessibilityLabel={selected.size === shownCards.length ? 'Desmarcar todos' : 'Selecionar todos'}
        onPress={() => setSelected(selected.size === shownCards.length ? new Set() : new Set(shownCards.map(card => card.source)))}
        style={[s.row, { gap: 6, padding: 10 }]}>
        <Icon name={selected.size === shownCards.length ? 'checkbox' : 'square-outline'} size={20} color={t.accent} />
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
      contentContainerStyle={[s.body, { paddingBottom: 96, gap: 10 }]} initialNumToRender={10}
      ListHeaderComponent={<View style={{ gap: 2, paddingHorizontal: 4, paddingBottom: 4 }}>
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
          accessibilityLabel={`${item.title}. Desativado ${item.when}. ${item.detail}.${entry ? ' Toque para editar.' : ''}`}
          onPress={() => entry && alarm && open(entry, alarm.id)} android_ripple={{ color: `${color}55` }}
          style={[s.row, { gap: 12, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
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
       keyExtractor={card => card.source} extraData={[optimistic, sending, selected]}
      stickySectionHeadersEnabled={false} renderSectionHeader={({ section }) => section.title ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${section.title}, ${section.count} ${section.count === 1 ? 'despertador' : 'despertadores'}`}
          accessibilityState={{ expanded: section.key === openGroup }}
          onPress={() => changeGroup(section.key === openGroup ? undefined : section.key)}
          android_ripple={{ color: t.tint }}
          style={[s.row, { minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderColor: t.border,
            backgroundColor: t.surface, borderRadius: 14, overflow: 'hidden' }]}>
          <Icon name={section.key === openGroup ? 'folder-open-outline' : 'folder-outline'} size={18} color={t.accent} />
          <View style={s.screen}><Txt bold size={16}>{section.title}</Txt></View>
          <Txt muted size={12}>{section.count}</Txt>
          <Icon name={section.key === openGroup ? 'chevron-up' : 'chevron-down'} color={t.muted} size={17} />
        </Pressable>
      ) : null}
    contentContainerStyle={[s.body, { paddingBottom: 96, gap: 10 }]} initialNumToRender={8} windowSize={5}
    ListHeaderComponent={<View style={[s.row, { gap: 12, paddingHorizontal: 4, paddingBottom: 4 }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt size={22} bold header>{upcoming === undefined ? 'Nenhum despertador ligado' : `Próximo alarme ${waitLabel(Math.ceil((upcoming - Date.now()) / 60_000))}`}</Txt>
        {upcoming !== undefined && <Txt muted>{nextRingLabel(DateTime.fromMillis(upcoming), now).split(' · ')[0]}</Txt>}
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
      : <Card><Txt bold>Nenhum despertador nos filtros atuais</Txt><Txt muted>Toque em Novo despertador ou escolha outras agendas nas configurações.</Txt></Card>}
    renderItem={({ item: card }) => {
      const { entry, alarm, source, title } = card;
      const calendar = entry.calendarId === null ? undefined : byId.get(entry.calendarId);
      const standalone = entry.kind === 'alarm';
      const on = optimistic[source] ?? card.active;
      const color = entry.color || calendar?.color || t.accent;
      const busy = sending === source;
      const offset = alarm.alarmOffset ?? 0;
      const details = [
        !standalone && calendar?.name,
        !standalone && (offset ? `${alarmDuration(offset)} antes de ${entry.title}` : title !== entry.title ? entry.title : undefined),
        !card.canRing && 'O compromisso já passou',
      ].filter(Boolean).join(' · ');
      const until = card.snoozedUntil === undefined ? undefined : DateTime.fromMillis(card.snoozedUntil);
      const waiting = until && `${card.postponedFrom === undefined ? 'Soneca' : 'Adiado'} ${until.toFormat(until.hasSame(now, 'day') ? 'HH:mm' : "ccc HH:mm", { locale: 'pt-BR' })}`;
      const status = on ? waiting ? waiting.toLowerCase()
        : card.nextAt ? `toca ${waitLabel(Math.ceil((card.nextAt - Date.now()) / 60_000))}` : '' : 'desligado';
      const removeCard = () => run(source, () => remove(card), 'Não foi possível excluir o despertador.');
      const picked = selected.has(source);
      return <SwipeAlarm disabled={!!sending || selecting} remove={removeCard}><Pressable accessibilityRole={selecting ? 'checkbox' : 'button'}
        accessibilityState={selecting ? { checked: picked } : undefined}
        accessibilityActions={[{ name: 'delete', label: 'Excluir despertador' }, { name: 'longpress', label: 'Selecionar' }]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === 'delete') void removeCard();
          if (event.nativeEvent.actionName === 'longpress') toggleSelected(source);
        }}
        accessibilityLabel={`${title}, ${card.time}, ${card.pauseLabel ?? card.dayLabel}, ${status}. ${selecting ? '' : 'Toque para editar. Segure para selecionar.'}`}
        onPress={() => selecting ? toggleSelected(source) : open(entry, alarm.id)}
        onLongPress={() => { if (selecting || sending) return; Vibration.vibrate(15); toggleSelected(source); }}
        android_ripple={{ color: `${color}55` }}
        style={{ borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14, gap: 4, overflow: 'hidden', borderWidth: picked ? 2 : 1,
          backgroundColor: on ? `${color}30` : t.surface, borderColor: picked ? t.accent : on ? `${color}99` : t.border }}>
        <View style={[s.row, { minHeight: 28 }]}>
          {selecting && <Icon name={picked ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={picked ? t.accent : t.muted} />}
          {card.pauseLabel && <Icon name="pause-circle-outline" size={17} color={on ? t.text : t.muted} />}
          <View style={{ flexShrink: 1 }}><Txt size={13} bold lines={1} color={on ? t.text : t.muted}>{card.pauseLabel ?? card.dayLabel}</Txt></View>
          <View style={{ flex: 1, minWidth: 60 }}><Txt size={13} muted lines={1}>{title}</Txt></View>
          {!selecting && on && (card.dismissible || card.snoozedUntil !== undefined) && <View style={[s.row, { gap: 10 }]}>
            {!!alarms?.postponeAlarm && <>
              <CardAction text={waiting ?? 'Adiar'} disabled={busy} onPress={() => setToPostpone(card)}
                label={waiting ? `${waiting}. Toque para mudar o horário de ${title}.` : `Adiar o próximo toque de ${title}`} />
              <View style={{ width: 1, height: 14, backgroundColor: t.muted }} />
            </>}
            {card.snoozedUntil !== undefined && card.postponedFrom === undefined
              ? <CardAction text="Desativar" label={`Desativar a soneca de ${title}`} disabled={busy} onPress={() => setSnoozeToStop(card)} />
              : <CardAction text="Dispensar" label={`Dispensar o próximo toque de ${title}`} disabled={busy} onPress={() => {
                const failure = 'Não foi possível dispensar o despertador.';
                void (card.snoozedUntil === undefined ? run(source, () => dismiss(card), failure) : stopSnooze(card, failure));
              }} />}
          </View>}
        </View>
        <View style={s.between}>
          <Text style={{ fontSize: 46, lineHeight: 54, color: on ? t.text : t.muted, fontWeight: on ? '700' : '300', letterSpacing: -0.5 }}>{card.time}</Text>
          <Switch accessibilityLabel={`Despertador ${title}`} value={on} disabled={selecting || busy || !card.canRing && !on}
            onValueChange={value => toggleAlarm(card, value)} trackColor={{ true: t.primary, false: t.border }}
            thumbColor={on ? t.switchThumb : undefined} />
        </View>
        {!!details && <Txt muted size={12} lines={2}>{details}</Txt>}
      </Pressable></SwipeAlarm>;
    }} />}
    {selecting && tab !== 'dismissed' && <View style={{ flexDirection: 'row', paddingHorizontal: 6, borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      {!!alarms?.postponeAlarm && <BulkAction icon="time-outline" label="Adiar" disabled={!soon.length || !!sending} onPress={() => setBulk('postpone')} />}
      <BulkAction icon="alarm-outline" label="Dispensar" disabled={!soon.length || !!sending} onPress={dismissChosen} />
      <BulkAction icon={anyOn ? 'power-outline' : 'power'} label={anyOn ? 'Desativar' : 'Ativar'} disabled={!!sending} onPress={switchChosen} />
      <BulkAction icon="create-outline" label="Editar" disabled={!!sending} onPress={() => setBulk('edit')} />
      <BulkAction icon="trash-outline" label="Excluir" danger disabled={!!sending} onPress={() => setBulk('delete')} />
    </View>}
    {bulk === 'delete' && <ConfirmDialog title={`Excluir ${plural(chosen.length, 'despertador', 'despertadores')}?`}
      description={chosen.length === 1 ? `${chosen[0].title} sai da lista. Você pode desfazer logo em seguida.`
        : `${chosen.slice(0, 3).map(card => card.title).join(', ')}${chosen.length > 3 ? ` e mais ${chosen.length - 3}` : ''} saem da lista. Você pode desfazer logo em seguida.`}
      confirmLabel="Excluir" danger icon="trash-outline" close={() => setBulk(undefined)}
      confirm={() => void runBulk(() => removeMany(chosen), 'Não foi possível excluir todos os despertadores. Os que saíram podem ser desfeitos.')} />}
    {bulk === 'postpone' && <BulkPostponeDialog cards={soon} total={chosen.length} close={() => setBulk(undefined)}
      done={(moved, failed) => {
        notify(failed ? `${plural(moved, 'despertador adiado', 'despertadores adiados')} · ${plural(failed, 'não pôde', 'não puderam')} ser adiado${failed === 1 ? '' : 's'}`
          : plural(moved, 'despertador adiado', 'despertadores adiados'));
        clearSelection();
        tick();
      }} />}
    {bulk === 'edit' && <BulkAlarmEdit cards={chosen} close={() => setBulk(undefined)}
      save={change => runBulk(async () => {
        await editMany(chosen, change);
        notify(plural(chosen.length, 'despertador alterado', 'despertadores alterados'));
      }, 'Não foi possível alterar os despertadores.')} />}
    {toPostpone && <PostponeDialog title={toPostpone.title} source={toPostpone.source} at={(toPostpone.snoozedUntil ?? toPostpone.nextAt)!}
      snoozed={toPostpone.snoozedUntil !== undefined && toPostpone.postponedFrom === undefined} postponedFrom={toPostpone.postponedFrom}
      undo={() => undoPostpone(toPostpone.source)} close={() => setToPostpone(undefined)} done={tick} />}
    {snoozeToStop && <ConfirmDialog title="Desativar a soneca?" description={`${snoozeToStop.title} não vai tocar de novo agora.`}
      cancelLabel="Manter soneca" confirmLabel="Desativar" danger icon="alarm-outline" close={() => setSnoozeToStop(undefined)}
      confirm={() => void stopSnooze(snoozeToStop, 'Não foi possível desativar a soneca.')} />}
  </>;
}
