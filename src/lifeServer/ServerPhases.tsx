import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, ScrollView, View } from 'react-native';
import { readPanelAddress } from '../airDomo/addressStore';
import { errorMessage } from '../shared/text';
import { Button, ErrorLabel, Icon, type IconName, s, Txt, useTheme } from '../ui';
import { sendBackup } from './backup';
import type { Phase, PhaseAction, PhaseState } from './phaseFormat';
import { readPhases, runPhase, serverAddress } from './serverApi';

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
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<{ phase: number; label: string }>();
  const working = useRef(false);
  useEffect(() => { void readPanelAddress().then(panel => setAddress(serverAddress(panel))); }, []);
  const refresh = useCallback(async () => {
    if (!address) return;
    try { setPhases(await readPhases(address)); setError(undefined); } catch (problem) { setError(errorMessage(problem, 'Não consegui ler as fases.')); }
  }, [address]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!working.current && AppState.currentState === 'active') void refresh(); }, 10_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const run = async (phase: Phase, action: PhaseAction) => {
    if (!address || working.current) return;
    working.current = true;
    setError(undefined);
    setBusy({ phase: phase.id, label: 'Preparando…' });
    let problem: string | undefined;
    try {
      if (action.kind === 'copy') await sendBackup(address, done => setBusy({ phase: phase.id, label: done < 1 ? `Enviando ${Math.floor(done * 100)}%` : 'Conferindo no servidor…' }));
      else if (action.kind === 'open' && action.url?.startsWith('https://')) await Linking.openURL(action.url);
      else if (action.kind === 'server') await runPhase(address, phase.id, action.label);
      else throw new Error('Esta fase pede uma versão mais nova do Life.');
    } catch (reason) { problem = errorMessage(reason, 'Não consegui concluir. Nada foi mudado no Life.'); }
    await refresh();
    if (problem) setError(problem);
    setBusy(undefined);
    working.current = false;
  };
  const press = (phase: Phase, action: PhaseAction) => action.confirm
    ? Alert.alert(phase.title, action.confirm, [{ text: 'Cancelar', style: 'cancel' }, { text: action.label, onPress: () => void run(phase, action) }])
    : void run(phase, action);

  if (address === '') return <View style={s.body}><Txt muted>Abra primeiro o painel do Air Domo neste celular e salve o endereço. O Life usa o mesmo servidor.</Txt></View>;
  return <ScrollView contentContainerStyle={[s.body, { gap: 12 }]}>
    <Txt muted>São quatro fases. A próxima só libera depois que os dados da anterior forem conferidos.</Txt>
    <ErrorLabel message={error} />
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
        {phase.actions.map(action => <Button key={action.label} title={action.label} busy={busy?.phase === phase.id}
          variant={phase.state === 'ready' ? undefined : 'secondary'} onPress={() => press(phase, action)} />)}
      </View>;
    })}
  </ScrollView>;
}
