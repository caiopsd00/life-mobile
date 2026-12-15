import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, FlatList, PanResponder, Pressable, SectionList, Switch, Text, View } from 'react-native';
import { alarms } from './alarms';
import { alarmCards, alarmDispatchKey, dismissedCards, groupAlarmCards, snoozesBySource, type AlarmCardState, type Dismissal, type Snooze } from './alarmList';
import { nextRingLabel, waitLabel } from './alarmLabels';
import { alarmDuration } from './AlarmSettings';
import type { Calendar, Entry, EventAlarm } from './model';
import { PostponeDialog } from './PostponeAlarm';
import { Card, ConfirmDialog, Icon, Txt, s, useTheme } from './ui';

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

export function AlarmList({ entries, allEntries, calendars, tab, changeTab, openGroup, changeGroup, created, moved, open, setActive, dismiss, undoPostpone, remove, report }: {
  entries: Entry[];
  /** Every alarm, also outside the screen filters, to name the dismissed ones. */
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
  const cards = useMemo(() => alarmCards(entries, now, snoozes, dispensed), [entries, now, snoozes, dispensed]);
  const dismissed = useMemo(() => dismissedCards(allEntries, dismissals, now), [allEntries, dismissals, now]);
  const upcoming = cards.reduce<number | undefined>((first, card) => {
    if (!(optimistic[card.source] ?? card.active)) return first;
    const at = card.snoozedUntil ?? card.nextAt;
    return at === undefined || first !== undefined && first <= at ? first : at;
  }, undefined);
  const sections = useMemo(() => {
    if (!cards.length) return [];
    if (tab === 'all') return [{ key: 'all', title: '', count: cards.length, data: cards }];
    return groupAlarmCards(cards).map(group => ({
      ...group, count: group.data.length, data: openGroup === group.key ? group.data : [],
    }));
  }, [cards, tab, openGroup]);
  const list = useRef<SectionList<AlarmCardState, (typeof sections)[number]>>(null);
  const createdIndex = tab === 'all' && created ? cards.findIndex(card => card.source === created) : -1;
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
    <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.border }]}>
      {([{ key: 'all', label: 'Todos' }, { key: 'groups', label: 'Grupos' }, { key: 'dismissed', label: 'Desativados' }] as const).map(({ key, label }) => (
        <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: tab === key }} onPress={() => changeTab(key)}
          style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: tab === key ? t.primary : t.alt }}>
          <Txt bold size={13} color={tab === key ? t.onPrimary : undefined}>{label}</Txt>
        </Pressable>
      ))}
    </View>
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
       keyExtractor={card => card.source} extraData={[optimistic, sending]}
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
    ListHeaderComponent={<View style={{ gap: 2, paddingHorizontal: 4, paddingBottom: 4 }}>
      <Txt size={22} bold header>{upcoming === undefined ? 'Nenhum despertador ligado' : `Próximo alarme ${waitLabel(Math.ceil((upcoming - Date.now()) / 60_000))}`}</Txt>
      {upcoming !== undefined && <Txt muted>{nextRingLabel(DateTime.fromMillis(upcoming), now).split(' · ')[0]}</Txt>}
      {!alarms && <Txt muted>O disparo nativo requer o APK do Life.</Txt>}
    </View>}
    ListEmptyComponent={<Card><Txt bold>Nenhum despertador nos filtros atuais</Txt><Txt muted>Toque em Novo despertador ou escolha outras agendas nas configurações.</Txt></Card>}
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
      return <SwipeAlarm disabled={!!sending} remove={removeCard}><Pressable accessibilityRole="button"
        accessibilityActions={[{ name: 'delete', label: 'Excluir despertador' }]}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'delete') void removeCard(); }}
        accessibilityLabel={`${title}, ${card.time}, ${card.pauseLabel ?? card.dayLabel}, ${status}. Toque para editar.`}
        onPress={() => open(entry, alarm.id)} android_ripple={{ color: `${color}55` }}
        style={{ borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14, gap: 4, overflow: 'hidden', borderWidth: 1,
          backgroundColor: on ? `${color}30` : t.surface, borderColor: on ? `${color}99` : t.border }}>
        <View style={[s.row, { minHeight: 28 }]}>
          {card.pauseLabel && <Icon name="pause-circle-outline" size={17} color={on ? t.text : t.muted} />}
          <View style={{ flexShrink: 1 }}><Txt size={13} bold lines={1} color={on ? t.text : t.muted}>{card.pauseLabel ?? card.dayLabel}</Txt></View>
          <View style={{ flex: 1, minWidth: 60 }}><Txt size={13} muted lines={1}>{title}</Txt></View>
          {on && (card.dismissible || card.snoozedUntil !== undefined) && <View style={[s.row, { gap: 10 }]}>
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
          <Switch accessibilityLabel={`Despertador ${title}`} value={on} disabled={busy || !card.canRing && !on}
            onValueChange={value => toggleAlarm(card, value)} trackColor={{ true: t.primary, false: t.border }}
            thumbColor={on ? t.switchThumb : undefined} />
        </View>
        {!!details && <Txt muted size={12} lines={2}>{details}</Txt>}
      </Pressable></SwipeAlarm>;
    }} />}
    {toPostpone && <PostponeDialog title={toPostpone.title} source={toPostpone.source} at={(toPostpone.snoozedUntil ?? toPostpone.nextAt)!}
      snoozed={toPostpone.snoozedUntil !== undefined && toPostpone.postponedFrom === undefined} postponedFrom={toPostpone.postponedFrom}
      undo={() => undoPostpone(toPostpone.source)} close={() => setToPostpone(undefined)} done={tick} />}
    {snoozeToStop && <ConfirmDialog title="Desativar a soneca?" description={`${snoozeToStop.title} não vai tocar de novo agora.`}
      cancelLabel="Manter soneca" confirmLabel="Desativar" danger icon="alarm-outline" close={() => setSnoozeToStop(undefined)}
      confirm={() => void stopSnooze(snoozeToStop, 'Não foi possível desativar a soneca.')} />}
  </>;
}
