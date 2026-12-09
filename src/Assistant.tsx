import { randomUUID } from 'expo-crypto';
import { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, View } from 'react-native';
import type { Calendar, Entry } from './model';
import { requestEvent } from './chatgpt/assistant';
import { chatGptNativeAvailable, connectChatGpt, connectionsUrl, disconnectChatGpt, readConnections, usageUrl, type ConnectionInfo, type Registration } from './chatgpt/session';
import { Button, Card, Chip, ErrorLabel, Field, Section, Txt, s, useTheme } from './ui';

export function Assistant({ profile, calendars, confirmEvent, viewEvent }: {
  profile: string; calendars: Calendar[];
  confirmEvent: (entry: Entry) => Promise<void>; viewEvent: (entry: Entry) => void;
}) {
  const t = useTheme();
  const [connection, setConnection] = useState<ConnectionInfo>();
  const [showAccount, setShowAccount] = useState(false);
  const [destination, setDestination] = useState<string>();
  const [prompt, setPrompt] = useState('');
  const [reply, setReply] = useState('');
  const [draft, setDraft] = useState<Entry>();
  const [saved, setSaved] = useState<Entry>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<'login' | 'request' | 'save' | 'disconnect'>();
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const available = calendars.filter(c => c.id !== 'alarms');
  const calendar = available.find(c => c.id === destination) ?? available.find(c => c.visible) ?? available[0];
  const draftCalendar = calendars.find(c => c.id === draft?.calendarId);

  useEffect(() => {
    mounted.current = true;
    void readConnections(profile).then(v => { if (mounted.current) setConnection(v); }, () => {
      if (mounted.current) setError('Não consegui abrir os dados de conexão com o ChatGPT.');
    });
    return () => { mounted.current = false; operation.current?.abort(); };
  }, [profile]);

  const run = async (action: typeof busy, work: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    const scope = new AbortController();
    operation.current = scope;
    setBusy(action); setError(undefined);
    const timeout = action === 'request' ? setTimeout(() => scope.abort(), 75_000) : undefined;
    try { await work(scope.signal); }
    catch (e) {
      if (!mounted.current) return;
      if (scope.signal.aborted) {
        if (action === 'request') setError('O pedido foi interrompido ou demorou demais. Nada foi salvo.');
      } else {
        setError(e instanceof Error ? e.message : 'Não foi possível concluir.');
      }
    } finally {
      clearTimeout(timeout);
      operation.current = null;
      if (mounted.current) setBusy(undefined);
    }
  };
  const connect = (account?: Registration) => void run('login', async signal => {
    await connectChatGpt(profile, account, signal);
    const connected = await readConnections(profile);
    if (!mounted.current) return;
    setConnection(connected); setShowAccount(false); setReply(''); setSaved(undefined); setDraft(undefined);
  });
  const submit = () => {
    if (!calendar || !prompt.trim() || !connection?.active) { setError('Conecte o ChatGPT, escolha a agenda e descreva o evento.'); return; }
    void run('request', async signal => {
      setReply(''); setDraft(undefined); setSaved(undefined);
      try {
        const result = await requestEvent(profile, prompt.trim(), randomUUID(), calendar.id, signal);
        if (!mounted.current || signal.aborted) return;
        if (result.draft) setDraft(result.draft);
        else setReply(result.reply);
      } catch (error) {
        if (mounted.current) {
          const state = await readConnections(profile).catch(() => undefined);
          if (state && mounted.current) setConnection(state);
        }
        throw error;
      }
    });
  };
  const browser = (url: string) => { void Linking.openURL(url).catch(() => setError('Não consegui abrir este endereço no navegador.')); };
  const isConnected = !!connection?.active;

  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    <View style={{ gap: 5 }}><Txt size={27} bold>Criar evento com IA</Txt>
      <Txt muted>Descreva um compromisso. Você revisa antes de salvar.</Txt></View>
    {!chatGptNativeAvailable ? <Section title="Disponível no APK do Life"><Txt muted>O login usa um módulo nativo e não funciona no Expo Go.</Txt></Section> :
      <Section title="Conta do ChatGPT">
        {!connection ? <ActivityIndicator color={t.accent} /> : <>
          {isConnected && <View style={s.between}>
            <View style={{ flex: 1, gap: 4 }}><Txt bold size={14}>{connection.active?.email || 'Conta conectada'}</Txt><Txt size={12} muted>Uso pela franquia do plano</Txt></View>
            <Chip text={showAccount ? 'Ocultar' : 'Gerenciar'} onPress={() => setShowAccount(v => !v)} />
          </View>}
          {(!isConnected || showAccount) && <>
            {connection.saved.filter(a => a.id !== connection.active?.id).map((acct, i) => <Button key={acct.id} variant="secondary"
              title={`Reconectar ${acct.email || `conta ${i + 1}`}`} busy={!!busy} onPress={() => connect(acct)} />)}
            {connection.active && <Button title="Renovar autorização" variant="secondary" busy={!!busy} onPress={() => connect(connection.active ?? undefined)} />}
            <Button title={connection.saved.length ? 'Conectar outra conta' : 'Entrar com ChatGPT'} busy={!!busy} onPress={() => connect()} />
            {connection.active && <Button title="Desconectar" variant="secondary" busy={!!busy} onPress={() => void run('disconnect', async () => {
              const revoked = await disconnectChatGpt(profile);
              const updated = await readConnections(profile);
              if (!mounted.current) return;
              setConnection(updated); setReply(''); setDraft(undefined); setSaved(undefined);
              if (!revoked) setError('Desconectado neste aparelho. Não consegui confirmar a revogação remota; revise nas configurações do ChatGPT.');
            })} />}
            <View style={s.wrap}><Chip text="Uso do plano" onPress={() => browser(usageUrl)} /><Chip text="Conexões no ChatGPT" onPress={() => browser(connectionsUrl)} /></View>
          </>}
        </>}
        {busy === 'login' && <><Txt size={13} muted>Termine a autorização no navegador e toque em “Voltar ao Life”.</Txt><Button title="Cancelar conexão" variant="secondary" onPress={() => operation.current?.abort()} /></>}
      </Section>}
    {chatGptNativeAvailable && isConnected && <Section title="Seu pedido">
      {available.length ? <View style={s.wrap}>{available.map(c => <Chip key={c.id} text={c.name} selected={calendar?.id === c.id} onPress={() => {
        if (operation.current) return;
        setDestination(c.id); setDraft(undefined); setSaved(undefined); setReply('');
      }} />)}</View> : <Txt muted>Crie uma agenda no menu Agendas antes de pedir um evento.</Txt>}
      <Field label="O que você quer agendar?" placeholder="Ex.: amanhã às 9h, dentista por 45 minutos" value={prompt} maxLength={700} editable={!busy} multiline
        onChangeText={v => { setPrompt(v); setDraft(undefined); setSaved(undefined); setReply(''); }} />
      <Txt size={12} muted>O Life envia só o texto deste pedido, a data atual e o fuso horário à OpenAI. Sua agenda não é consultada nem enviada.</Txt>
      <Button title="Montar evento" icon="sparkles-outline" busy={!!busy} onPress={submit} />
      {busy === 'request' && <Button title="Cancelar pedido" variant="secondary" onPress={() => operation.current?.abort()} />}
    </Section>}
    <ErrorLabel message={error} />
    {!!reply && <Card><Txt bold>ChatGPT</Txt><Txt>{reply}</Txt><Txt muted size={12}>Nenhum evento foi salvo.</Txt></Card>}
    {draft && <Section title="Revise o evento">
      <Txt bold size={21}>{draft.title}</Txt><Txt>{dateLabel(draft)}</Txt>
      <Txt muted size={13}>{draftCalendar?.name ?? 'Agenda não encontrada'} · {draft.zone}</Txt>
      {!!draft.location && <Txt>{draft.location}</Txt>}{!!draft.description && <Txt muted>{draft.description}</Txt>}
      <Txt muted size={12}>Sem alerta, recorrência ou envio de convite.</Txt>
      <Button title="Confirmar e salvar" icon="checkmark" busy={!!busy} onPress={() => void run('save', async () => {
        if (!draftCalendar) throw new Error('A agenda escolhida não está mais disponível. Monte o evento novamente.');
        await confirmEvent(draft);
        if (!mounted.current) return;
        setSaved(draft); setDraft(undefined); setPrompt('');
      })} />
      <Button title="Descartar proposta" variant="secondary" busy={!!busy} onPress={() => setDraft(undefined)} />
    </Section>}
    {saved && <Section title="Evento salvo"><Txt>{saved.title} · {dateLabel(saved)}</Txt><Button title="Ver na agenda" variant="secondary" onPress={() => viewEvent(saved)} /></Section>}
  </ScrollView>;
}

function dateLabel(entry: Entry) {
  const short = (d: string) => DateTime.fromISO(d).toFormat('dd/MM/yyyy');
  const start = short(entry.startDay), end = short(entry.endDay);
  if (entry.allDay) return `${entry.startDay === entry.endDay ? start : `${start} a ${end}`} · Dia inteiro`;
  return `${start} às ${entry.startTime} → ${entry.startDay !== entry.endDay ? `${end} às ` : ''}${entry.endTime}`;
}
