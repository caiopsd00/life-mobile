import { DateTime } from 'luxon';
import { type ComponentRef, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, type LayoutChangeEvent, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { readPanelAddress } from '../../core/airDomo/address';
import { domoCalendar } from '../../core/airDomo/reservations';
import { alarmCards, alarmDispatchKey, distinctAlarmCards, snoozesBySource } from '../../core/alarms/alarmList';
import { panelRings } from '../../core/alarms/routineAlarms';
import { ofPanel, panelPlace, type PanelPlace, withPanelAlarms } from '../../core/alarms/panelAlarms';
import type { KeptRing } from '../../core/alarms/phoneAlarms';
import {
  choiceOf, chosenQuiet, endLabel, longestQuiet, markedLabel, nothingMarked, offersNoAgenda, panelKinds, type QuietChoice, quietEnd, type QuietNow, readQuietChoice, saveQuietChoice, silencedLabel, wasDueLabel,
} from '../../core/alarms/quiet';
import { type Calendar, type Entry, noAgenda } from '../../core/model';
import { filterGroups } from '../../core/settings/displaySettings';
import { readDomoCalendar } from '../airDomo/addressStore';
import { alarms } from '../phone/alarms';
import { CheckRow, FilterGroup, type FilterOption, groupNames } from '../settings/FilterGroup';
import { Button, DurationWheels, ErrorLabel, Fold, ModalCard, s, Txt, useTheme } from '../ui';
import type { QuietActions } from './useQuiet';

type Props = {
  quiet: QuietNow | null; calendars: Calendar[];
  /** Every alarm; nothing while they are read. */
  entries?: Entry[];
  /** Android gets the plan of what is on screen: one of an older app does not say which agenda each alarm is of. */
  sendPlan: () => Promise<unknown> | undefined;
  actions: QuietActions; openPanel: (place: PanelPlace) => void; close: () => void;
};
type Start = { choice: QuietChoice; panel: boolean; airbnb?: string };

export function QuietDialog(props: Props) {
  const { quiet, calendars, close } = props;
  const t = useTheme();
  const [start, setStart] = useState<Start>();
  const saving = useRef(false);
  const opened = useRef({ quiet, calendars });
  useEffect(() => {
    const { quiet, calendars } = opened.current;
    void Promise.all([readQuietChoice(), readPanelAddress(), readDomoCalendar()]).then(([last, address, domo]) => setStart({
      choice: quiet ? choiceOf(quiet, calendars.map(({ id }) => id), last.minutes) : last, panel: !!address, airbnb: domoCalendar(calendars, domo)?.id,
    }));
  }, []);
  return <ModalCard title="Não perturbe" icon="moon-outline" close={() => { if (!saving.current) close(); }}>
    {start ? <Choices {...props} start={start} saving={saving} /> : <ActivityIndicator color={t.accent} style={{ paddingVertical: 40 }} />}
  </ModalCard>;
}

/** The current minute, which moves the end shown while the time does not run yet. */
function useMinute() {
  const [now, setNow] = useState(() => DateTime.local().startOf('minute'));
  const look = useCallback(() => setNow(current => { const next = DateTime.local().startOf('minute'); return +next === +current ? current : next; }), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => { timer = setTimeout(() => { look(); wait(); }, 60_050 - Date.now() % 60_000); };
    wait();
    const listener = AppState.addEventListener('change', look);
    return () => { clearTimeout(timer); listener.remove(); };
  }, [look]);
  return [now, look] as const;
}

/** One part is open at a time, so the time and the button never leave the screen. */
type Part = 'time' | 'marked' | 'kept';

function Choices({ quiet, calendars, entries, sendPlan, actions, openPanel, close, start, saving }: Props & { start: Start; saving: { current: boolean } }) {
  const { height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [now, look] = useMinute();
  const [choice, setChoice] = useState(start.choice);
  // "Até eu desligar" only comes marked when it is already so.
  const [forever, setForever] = useState(quiet?.until === 0);
  /** `from`: what the wheels showed when he first moved them. */
  const [chosen, setChosen] = useState<{ minutes: number; from: number }>();
  // Until the user moves the time, the end that is already on stays, and the wheels follow what is left of it.
  const timed = chosen !== undefined;
  const minutes = chosen?.minutes ?? (quiet?.until ? Math.min(longestQuiet, Math.max(1, Math.ceil((quiet.until - +now) / 60_000))) : start.choice.minutes);
  const [part, setPart] = useState<Part | undefined>(quiet ? undefined : 'time');
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const opening = useRef<Part>(undefined);
  const [groupsOpen, setGroupsOpen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const until = forever ? 0 : quiet?.until && !timed ? quiet.until : quietEnd(+now, minutes);

  const option = (id: string, label: string, color?: string): FilterOption => ({ id, label, color, checked: !choice.except.includes(id) });
  const unassigned = offersNoAgenda(choice, entries);
  const groups = filterGroups('alarms', calendars, start.airbnb).map(({ id, calendars: members }) => ({ id, options: [
    ...members.map(({ id, name, color }) => option(id, name, color)), ...id === 'mine' && unassigned ? [option(noAgenda, 'Sem agenda')] : []] })).filter(({ options }) => options.length);
  const next = chosenQuiet(choice, groups.flatMap(({ options }) => options.map(({ id }) => id)), start.panel, until);
  const markAgendas = (options: FilterOption[], checked: boolean) => setChoice(current => {
    const others = current.except.filter(id => !options.some(item => item.id === id));
    return { ...current, except: checked ? others : [...others, ...options.map(({ id }) => id)] };
  });
  const markKinds = (options: FilterOption[], checked: boolean) => setChoice(current => ({ ...current, domo: panelKinds.map(({ kind }) => kind).filter(kind =>
    options.some(({ id }) => id === kind) ? checked : current.domo.includes(kind)) }));
  const group = (id: string) => ({ open: groupsOpen.includes(id), toggle: () => setGroupsOpen(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]) });

  const cards = useMemo(() => {
    if (!entries) return;
    try {
      const dispensed = new Set((alarms?.dispensed() ?? []).map(({ source, at }) => alarmDispatchKey(source, at)));
      const current = DateTime.local();
      return distinctAlarmCards(withPanelAlarms(alarmCards(entries, current, snoozesBySource(alarms?.snoozes() ?? []), dispensed), panelRings(), current));
    } catch { return; }
  }, [entries, now, quiet]);
  const nothing = nothingMarked(next);

  const save = async () => {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(undefined);
    try {
      await sendPlan();
      if (await actions.turnOn(next)) {
        void saveQuietChoice({ ...choice, minutes: quiet && !timed ? start.choice.minutes : minutes }).catch(() => undefined);
        close();
        return;
      }
      look();
      setError('Esse horário acabou de passar. Confira o novo e toque de novo.');
    } catch { setError(`Não foi possível ${quiet ? 'mudar' : 'ligar'} o Não perturbe. Tente de novo.`); }
    saving.current = false; setBusy(false);
  };

  const show = (id?: Part) => { opening.current = id; setPart(id); };
  const fold = (id: Part) => ({ open: part === id, toggle: () => show(part !== id ? id : quiet ? undefined : 'time') });
  /** One just opened comes into sight. */
  const place = (id: Part) => ({ onLayout: ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    if (opening.current !== id) return;
    opening.current = undefined;
    scroller.current?.scrollTo({ y: layout.y });
  } });
  const end = endLabel(until, now);
  const lead = <Txt size={14} muted>O que estiver marcado não toca: vira só notificação. Quando desligar, toca tudo o que ficou guardado.</Txt>;
  const time = <View {...place('time')}>{part === 'time' ? <View style={{ gap: 4 }}>
    {/* Wheels scroll by hand: another number that comes by itself needs new ones. */}
    {!forever && <DurationWheels key={chosen?.from ?? minutes} value={minutes} min={1} max={longestQuiet} minuteStep={1} change={value => setChosen(current => ({ minutes: value, from: current?.from ?? minutes }))} />}
    <CheckRow label="Até eu desligar" checked={forever} toggle={() => setForever(!forever)} />
  </View> : <Fold title="Tempo" summary={end[0].toUpperCase() + end.slice(1)} {...fold('time')} />}</View>;
  const rest = <>
    <View {...place('marked')}><Fold title="O que fica em silêncio" below summary={markedLabel(next)} {...fold('marked')}>
      <View>
        <CheckRow label="Despertadores avulsos" checked={choice.standalone} toggle={() => setChoice(current => ({ ...current, standalone: !current.standalone }))} />
        {groups.map(({ id, options }) => <FilterGroup key={id} title={groupNames[id]} options={options} mark={markAgendas} {...group(id)} />)}
        {start.panel && <FilterGroup title="Esteira do Air Domo" mark={markKinds} {...group('panel')}
          options={panelKinds.map(({ kind, label }) => ({ id: kind, label, checked: choice.domo.includes(kind) }))} />}
      </View>
    </Fold></View>
    {quiet && <KeptAlarms kept={quiet.kept} now={now} actions={actions} openPanel={openPanel} {...place('kept')} {...fold('kept')} />}
  </>;
  // Where the wheels would push the button away, as with large letters on a small phone, all of it scrolls but the button.
  const tight = height - insets.top - insets.bottom < 490 + 190 * fontScale;
  const scroll = (children: ReactNode) => <ScrollView ref={scroller} style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 12 }}>{children}</ScrollView>;
  return <>
    {tight ? scroll(<>{lead}{time}{rest}</>) : <>{lead}{time}{scroll(rest)}</>}
    <View accessibilityLiveRegion="polite"><Txt size={13} bold>{nothing ? 'Escolha pelo menos um.' : cards && silencedLabel(cards, next, now)?.replace(/ mais (\d+)$/, '\u00a0mais\u00a0$1') || ' '}</Txt></View>
    <ErrorLabel message={error} />
    {quiet ? <View style={s.wrap}>
      <Button title={until === quiet.until ? 'Salvar' : `Salvar ${end}`} busy={busy} disabled={nothing} onPress={() => void save()} style={{ flexGrow: 1 }} />
      <Button title="Desligar agora" variant="secondary" disabled={busy} onPress={() => { close(); void actions.end(quiet); }} style={{ flexGrow: 1 }} />
    </View> : <Button title={`Ligar ${end}`} busy={busy} disabled={nothing} onPress={() => void save()} />}
  </>;
}

/** What rings when it ends, to be dismissed before that. A dismissed one stays in its place, with the way back: a notice would be behind the window. */
function KeptAlarms({ kept, now, actions, openPanel, open, toggle, onLayout }: {
  kept: KeptRing[]; now: DateTime; actions: QuietActions; openPanel: (place: PanelPlace) => void; open: boolean; toggle: () => void; onLayout: (event: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  const [gone, setGone] = useState<KeptRing[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const key = ({ source, at }: KeptRing) => `${source}@${at}`;
  const waiting = new Set(kept.map(key));
  const rows = [...kept, ...gone.filter(ring => !waiting.has(key(ring)))].sort((a, b) => a.at - b.at);
  if (!rows.length) return null;
  const run = async (job: () => Promise<boolean>, late: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { if (!await job()) setError(late); } catch { setError('Não deu certo. Tente de novo.'); }
    setBusy(false);
  };
  const forget = (ring: KeptRing) => setGone(current => current.filter(item => key(item) !== key(ring)));
  const dismiss = async (ring: KeptRing) => {
    // Its row is held before it leaves the ones Android keeps, so that it does not blink.
    setGone(current => [...current, ring]);
    let done = false;
    try { done = await actions.dismiss(ring); } finally { if (!done) forget(ring); }
    return done;
  };
  return <View onLayout={onLayout}><Fold title={kept.length ? `Guardados (${kept.length})` : 'Guardados'} summary="" open={open} toggle={toggle}>
    <View>
      {rows.map(ring => {
        const off = !waiting.has(key(ring));
        const [label, act] = off ? ['Desfazer', () => run(async () => { const back = await actions.undoDismiss(ring); if (back) forget(ring); return back; }, 'Este já não pode voltar.')]
          : ofPanel(ring.source) ? ['Abrir', () => openPanel(panelPlace(ring.source))]
          : ['Dispensar', () => run(() => dismiss(ring), 'Este já não está guardado.')];
        return <View key={key(ring)} style={[s.row, { minHeight: 56, paddingLeft: 8, borderBottomWidth: 1, borderColor: t.border }]}>
          <View style={{ flex: 1, paddingVertical: 8, gap: 2 }}>
            <Txt bold lines={2} color={off ? t.muted : undefined}>{ring.title}</Txt>
            <Txt size={12} muted>{off ? 'Dispensado' : `Era para tocar ${wasDueLabel(ring.at, now)}`}</Txt>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${ring.title}`} disabled={busy} onPress={() => void act()} android_ripple={{ color: t.tint }}
            style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 10 }}><Txt size={14} bold color={t.accent}>{label}</Txt></Pressable>
        </View>;
      })}
      <ErrorLabel message={error} />
    </View>
  </Fold></View>;
}
