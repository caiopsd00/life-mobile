import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, ScrollView, View } from 'react-native';
import { readPanelAddress } from '../../core/airDomo/address';
import { errorMessage } from '../../core/shared/text';
import { Button, ErrorLabel, Icon, type IconName, s, Txt, useTheme } from '../ui';
import { dismissRefused } from '../../core/storage/exchangePhone';
import { sendBackup } from './backup';
import { BetweenTwo, WithoutServer } from './BetweenTwo';
import { ChooseAgendas } from './ChooseAgendas';
import { onServerNews, talkProblem, watchTalks } from './exchange';
import { RestoreCopy } from './RestoreCopy';
import { sendToServer } from './follow';
import { ask } from './ask';
import { allBackQuestion, allThere, type LifeParts, someThere, stillToDo } from './parts';
import { bringAllBack, readParts } from './passing';
import { compareNow, type Phase, type PhaseAction, type PhaseState } from '../../core/protocol/phaseFormat';
import { currentPhaseRun, runPhaseAction, watchPhaseRun } from './phaseRun';
import { isDev, onlyLife, readPhases, runPhase, serverAddress } from './serverApi';
import { percent } from './texts';

const looks: Record<PhaseState, { icon: IconName; label: string }> = {
  locked: { icon: 'lock-closed-outline', label: 'Bloqueada' },
  ready: { icon: 'play-circle-outline', label: 'Pode rodar' },
  running: { icon: 'sync-outline', label: 'Rodando' },
  checking: { icon: 'search-outline', label: 'Em conferência' },
  done: { icon: 'checkmark-circle-outline', label: 'Concluída' },
  failed: { icon: 'alert-circle-outline', label: 'Precisa de atenção' },
};

/** The steps of taking the Life to the server. The server says what each one is and when it may run; the phone only shows and obeys. */
export function ServerPhases() {
  const t = useTheme();
  const [address, setAddress] = useState<string>();
  const [phases, setPhases] = useState<Phase[]>();
  /** Why the steps could not be read. What went wrong with an action is `problem`, which reading them does not solve. */
  const [error, setError] = useState<string>();
  const { busy, problem } = useSyncExternalStore(watchPhaseRun, currentPhaseRun);
  const [restoring, setRestoring] = useState(false);
  const [choosing, setChoosing] = useState(false);
  /** Read from this phone, also with the server out of reach. */
  const [parts, setParts] = useState<LifeParts>();
  const idle = !busy;
  useEffect(() => { void readPanelAddress().then(panel => setAddress(serverAddress(panel))); }, []);
  const readHere = useCallback(() => readParts().then(setParts, () => undefined), []);
  useEffect(() => {
    const read = () => void readHere();
    const stops = [onServerNews(read), watchTalks(read)];
    return () => { for (const stop of stops) stop(); };
  }, [readHere]);
  const refresh = useCallback(async () => {
    void readHere();
    if (!address) return;
    try {
      setPhases(await readPhases(address));
      setError(undefined);
      // It answers now: whether it also takes what this phone tells is seen again.
      if (talkProblem()) void sendToServer();
    } catch (reason) { setError(errorMessage(reason, 'Não consegui ler as fases.')); }
  }, [address, readHere]);
  useEffect(() => {
    // Also once an action ends: it may be from before this screen was opened.
    void refresh();
    if (!idle) return;
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 10_000);
    return () => clearInterval(timer);
  }, [refresh, idle]);

  const run = (phase: Phase, action: PhaseAction) => void runPhaseAction(phase.id, async say => {
    if (!address) return;
    try {
      if (action.kind === 'copy') await sendBackup(address, done => say(done < 1 ? `Enviando ${percent(done)}` : 'Conferindo no servidor…'));
      else if (action.kind === 'open' && action.url?.startsWith('https://')) await Linking.openURL(action.url);
      else if (action.kind === 'server') {
        await runPhase(address, phase.id, action.label);
        // The comparison of the two databases is the phone's to do.
        if (action.label === compareNow) { say('Conferindo com o servidor…'); await sendToServer(true); }
      }
      else throw new Error('Esta fase pede uma versão mais nova do Life.');
    } finally { await refresh(); }
  });
  const press = (phase: Phase, action: PhaseAction) => {
    if (action.kind === 'restore') setRestoring(true);
    else if (action.kind === 'agendas') setChoosing(true);
    else if (action.confirm) Alert.alert(phase.title, action.confirm, [{ text: 'Cancelar', style: 'cancel' }, { text: action.label, onPress: () => run(phase, action) }]);
    else run(phase, action);
  };

  if (address === '') return <View style={s.body}>
    <Txt muted>Abra primeiro o painel do Air Domo neste celular e salve o endereço. O Life usa o mesmo servidor.</Txt>
    <ErrorLabel message={problem} />
    {parts && someThere(parts.sides) && <WithoutServer />}
  </View>;
  const choosable = phases?.find(phase => phase.actions.some(({ kind }) => kind === 'agendas'));
  const between = (brief: boolean) => address && parts && <BetweenTwo address={address} parts={parts} answers={!error} brief={brief} dismiss={id => void dismissRefused([id]).then(readHere, () => undefined)} />;
  if (parts && allThere(parts)) {
    const last = phases?.at(-1);
    const left = last ? stillToDo(last) : [];
    const wrong = last?.state === 'failed' || left.length > 0;
    return <ScrollView contentContainerStyle={[s.body, { gap: 12 }]}>
      <ErrorLabel message={problem} />
      {between(true)}
      {wrong ? <Txt>{last?.note}</Txt> : !error && !parts.problem && <Txt muted>O servidor cuida das suas agendas e dos despertadores, e o celular toca.</Txt>}
      {busy && <Txt bold size={13}>{busy.label}</Txt>}
      {last && left.map(action => <Button key={action.label} title={action.label} busy={!!busy} onPress={() => press(last, action)} />)}
      {/* Out of reach, the way back is the one above. */}
      {!error && !parts.problem && <Button title="Trazer tudo de volta para o celular" variant="secondary" busy={!!busy}
        onPress={() => ask(allBackQuestion, () => void runPhaseAction(last?.id ?? 5, bringAllBack))} />}
    </ScrollView>;
  }
  return <ScrollView contentContainerStyle={[s.body, { gap: 12 }]}>
    <Txt muted>Uma fase por vez: a próxima só libera depois que os dados da anterior forem conferidos.</Txt>
    {isDev() && <Txt muted>{onlyLife}</Txt>}
    <ErrorLabel message={problem ?? error} />
    {between(false)}
    {!phases && (error ? <Button title="Tentar de novo" icon="refresh" onPress={() => void refresh()} /> : <ActivityIndicator color={t.accent} />)}
    {phases?.map(phase => {
      const look = looks[phase.state] ?? looks.locked;
      const locked = phase.state === 'locked';
      return <View key={phase.id} style={{ gap: 10, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
        <View style={[s.row, { gap: 10 }]}>
          <Icon name={look.icon} size={22} color={locked ? t.muted : t.accent} />
          <View style={s.screen}><Txt bold>{phase.id}. {phase.title}</Txt><Txt muted size={12}>{look.label}</Txt></View>
        </View>
        <Txt muted={locked} size={14}>{phase.text}</Txt>
        {!!phase.note && <Txt muted size={13}>{phase.note}</Txt>}
        {busy?.phase === phase.id && <Txt bold size={13}>{busy.label}</Txt>}
        {/* Without the same Life on both, there is nothing to choose yet. */}
        {phase.actions.filter(({ kind, label }) => (kind !== 'agendas' || !parts?.apart) && !(isDev() && (kind === 'agendas' || label === compareNow))).map(action => <Button key={action.label} title={action.label} busy={busy?.phase === phase.id}
          variant={phase.state === 'ready' ? undefined : 'secondary'} onPress={() => press(phase, action)} />)}
      </View>;
    })}
    {restoring && address && <RestoreCopy address={address} close={() => { setRestoring(false); void refresh(); }} />}
    {choosing && address && choosable && parts && !parts.apart && <ChooseAgendas address={address} phase={choosable.id} parts={parts} passing={choosable.passing} close={() => setChoosing(false)} />}
  </ScrollView>;
}
