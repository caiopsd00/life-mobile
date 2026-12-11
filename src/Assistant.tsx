import { randomUUID } from 'expo-crypto';
import { AssistantActionCard, type DraftReview } from './AssistantActionCard';
import { AssistantComposer } from './AssistantComposer';
import type { Approval } from './chatgpt/actions';
import { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Image, Keyboard, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import type { Calendar, Entry } from './model';
import { requestChat } from './chatgpt/assistant';
import { attachmentUri, pickAttachments, removeAttachment } from './chatgpt/attachments';
import { canDictate, dictation } from './chatgpt/dictation';
import { explainToolFailure, maxChatReply, maxChatText, pendingAssistantAction, type Attachment, type ChatMessage, type ChatScope, type Proposal, type ToolTrace } from './chatgpt/history';
import { chatGptNativeAvailable, connectChatGpt, connectionsUrl, disconnectChatGpt, readConnections, usageUrl, type ConnectionInfo, type Registration } from './chatgpt/session';
import { clearAssistantChat, resolveAssistantAction, readChatPage, startChatTurn, updateChatReply } from './storage';
import { Button, Card, ErrorLabel, Icon, IconButton, ModalCard, Section, Txt, s, useTheme } from './ui';

type ChatProps = { calendars: Calendar[]; eventSaved: () => void | Promise<void>; viewEvent: (entry: Entry) => void };

export function Assistant({ profile, ...chatProps }: ChatProps & { profile: string }) {
  const t = useTheme();
  const [connection, setConnection] = useState<ConnectionInfo>();
  const [showAccount, setShowAccount] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController>(null);

  useEffect(() => {
    let active = true;
    void readConnections(profile).then(state => { if (active) setConnection(state); }, () => {
      if (active) setError('Não consegui abrir a conexão com o ChatGPT.');
    });
    return () => { active = false; operation.current?.abort(); };
  }, [profile]);

  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    const job = new AbortController();
    operation.current = job;
    setBusy(true); setError(undefined);
    try {
      await work(job.signal);
      if (!job.signal.aborted) {
        const state = await readConnections(profile);
        if (!job.signal.aborted) { setConnection(state); setShowAccount(false); }
      }
    } catch (error) {
      if (!job.signal.aborted) setError(messageOf(error));
    } finally {
      operation.current = null;
      setBusy(false);
    }
  };

  const connect = (account?: Registration) => void run(signal => connectChatGpt(profile, account, signal));
  const browser = (url: string) => { void Linking.openURL(url).catch(() => setError('Não consegui abrir o navegador.')); };
  if (!chatGptNativeAvailable) return <View style={s.body}><Section title="Assistente do Life"><Txt muted>O chat requer o APK do Life.</Txt></Section></View>;
  const account = connection?.active;
  const accountControls = <>
    <View style={s.between}><Txt bold size={18}>Conta do ChatGPT</Txt>
      {account && <IconButton icon="close" label="Fechar conta" onPress={() => { if (!operation.current) setShowAccount(false); }} />}</View>
    {account && <Txt muted>{account.email || 'Conta conectada'} · Uso pela franquia do plano</Txt>}
    <ScrollView style={{ maxHeight: 240 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
      {connection?.saved.filter(item => item.id !== account?.id).map((item, index) =>
        <Button key={item.id} title={`Reconectar ${item.email || `conta ${index + 1}`}`} variant="secondary" disabled={busy} onPress={() => connect(item)} />)}
      {account && <Button title="Renovar autorização" variant="secondary" disabled={busy} onPress={() => connect(account)} />}
      <Button title={connection?.saved.length ? 'Conectar outra conta' : 'Entrar com ChatGPT'} busy={busy} onPress={() => connect()} />
      {account && <Button title="Desconectar" variant="secondary" disabled={busy} onPress={() => void run(async () => {
        const revoked = await disconnectChatGpt(profile);
        if (!revoked) setError('Desconectado neste aparelho. Confira a revogação nas conexões do ChatGPT.');
      })} />}
    </ScrollView>
    {busy && <>
      <Txt muted size={13}>Conclua a autorização no navegador e toque em “Voltar ao Life”.</Txt>
      <Button title="Cancelar conexão" variant="secondary" onPress={() => operation.current?.abort()} />
    </>}
    <View style={s.wrap}><Button title="Uso do plano" variant="secondary" onPress={() => browser(usageUrl)} />
      <Button title="Conexões" variant="secondary" onPress={() => browser(connectionsUrl)} /></View>
    <ErrorLabel message={error} />
  </>;

  return account ? <View style={s.screen}>
    <Chat key={`${profile}:${account.id}`} scope={{ profile, account: account.id }} accountLabel={account.email} {...chatProps}
      openAccount={() => setShowAccount(true)} accountMenuOpen={showAccount} />
    {showAccount && <ModalCard close={() => { if (!operation.current) setShowAccount(false); }}>{accountControls}</ModalCard>}
  </View> : <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
    {connection || error ? <Card>{accountControls}</Card> : <ActivityIndicator color={t.accent} />}
  </ScrollView>;
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir esta ação.';
const newFirst = (data: ChatMessage[], message: ChatMessage) => {
  const index = data.findIndex(item => item.id === message.id);
  if (index < 0) return [message, ...data];
  return data.map(item => item.id === message.id ? message : item);
};

function Chat({ scope, accountLabel, calendars, eventSaved, viewEvent, openAccount, accountMenuOpen }: ChatProps & {
  scope: ChatScope; accountLabel: string; openAccount: () => void; accountMenuOpen: boolean;
}) {
  const t = useTheme();
  const [messages, setMessages] = useState<ChatMessage[]>();
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [text, setText] = useState('');
  const [draftFiles, setDraftFiles] = useState<Attachment[]>([]);
  const [reviews, setReviews] = useState<Record<number, DraftReview>>({});
  const [spoken, setSpoken] = useState(false);
  const [speechSupported] = useState(canDictate);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState<'send' | 'pick' | 'save' | 'clear'>();
  const [workingId, setWorkingId] = useState<number>();
  const [stage, setStage] = useState('Preparando contexto…');
  const [error, setError] = useState<string>();
  const [clear, setClear] = useState(false);
  const [image, setImage] = useState<Attachment>();
  const files = useRef<Attachment[]>([]);
  const alive = useRef(false);
  const pending = useRef(false);
  const listening = useRef(false);
  const operation = useRef<AbortController>(null);
  const history = useRef<FlatList<ChatMessage>>(null);
  const pageLoading = useRef(false);
  const { profile, account } = scope;

  const reload = () => {
    setError(undefined);
    void readChatPage({ profile, account }).then(page => {
      if (!alive.current) return;
      setMessages(page.messages); setHasMore(page.hasMore);
    }).catch(error => { if (alive.current) setError(messageOf(error)); });
  };

  useEffect(() => {
    alive.current = true;
    reload();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' && listening.current) void dictation?.cancelDictation().catch(() => undefined);
    });
    return () => {
      alive.current = false;
      subscription.remove();
      operation.current?.abort();
      if (listening.current) void dictation?.cancelDictation().catch(() => undefined);
      files.current.forEach(removeAttachment);
      files.current = [];
    };
  }, [profile, account]);

  const loadOlder = async () => {
    const before = messages?.at(-1)?.id;
    if (!before || !hasMore || pageLoading.current || clear || busy === 'clear') return;
    pageLoading.current = true;
    setLoadingMore(true);
    try {
      const page = await readChatPage(scope, before);
      if (alive.current) {
        setMessages(current => [...(current ?? []), ...page.messages]);
        setHasMore(page.hasMore);
      }
    } catch (error) { if (alive.current) setError(messageOf(error)); }
    finally { pageLoading.current = false; if (alive.current) setLoadingMore(false); }
  };

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (pending.current || listening.current) return;
    pending.current = true;
    setBusy(kind); setError(undefined);
    try { await work(); }
    catch (error) { if (alive.current) setError(messageOf(error)); }
    finally { pending.current = false; if (alive.current) setBusy(undefined); }
  };

  const publish = (message: ChatMessage) => {
    if (alive.current) setMessages(current => newFirst(current ?? [], message));
  };

  const send = () => {
    const body = text.trim();
    if (!messages || (body === '' && !draftFiles.length)) return;
    Keyboard.dismiss();
    void run('send', async () => {
      const attachments = files.current;
      files.current = [];
      const job = new AbortController();
      operation.current = job;
      const timeout = setTimeout(() => job.abort(), 150_000);
      let current: (ChatMessage & { role: 'assistant' }) | undefined;
      let partialReasoning = '';
      let partialText = '';
      let frame: number | undefined;
      const clearFrame = () => { if (frame !== undefined) cancelAnimationFrame(frame); frame = undefined; };
      try {
        const pair = await startChatTurn(scope, { role: 'user', text: body, attachments, ...(spoken ? { dictated: true } : {}) });
        if (pair.pending.role !== 'assistant') throw new Error('Não consegui iniciar a resposta.');
        current = pair.pending;
        if (alive.current) {
          setText(''); setSpoken(false); setDraftFiles([]); setStage('Preparando contexto…'); setWorkingId(current.id);
          setMessages(previous => [pair.pending, pair.sent, ...(previous ?? [])]);
          requestAnimationFrame(() => history.current?.scrollToOffset({ offset: 0, animated: true }));
        }
        if (job.signal.aborted) throw new Error('Envio interrompido.');
        const result = await requestChat(scope, pair.sent.id, job.signal, progress => {
          if (!alive.current || job.signal.aborted) return;
          if (progress.stage === 'retry') {
            clearFrame();
            partialReasoning = '';
            partialText = '';
            if (current) publish(current);
            setStage('Tentando novamente…');
            return;
          }
          const label = progress.stage === 'tool' ? 'Validando proposta…' : progress.stage === 'reasoning' ? 'Gerando resumo do raciocínio…' : 'Respondendo…';
          setStage(label);
          if (progress.update && current) {
            current = { ...current, ...progress.update };
            partialReasoning = '';
            publish(current);
          }
          if (progress.text) {
            if (progress.stage === 'reasoning') partialReasoning = (partialReasoning + progress.text).slice(0, maxChatReply);
            if (progress.stage === 'answer') partialText = (partialText + progress.text).slice(0, maxChatReply);
            if (frame === undefined) frame = requestAnimationFrame(() => {
              frame = undefined;
              if (current) publish({ ...current, text: partialText,
                reasoning: [current.reasoning, partialReasoning].filter(Boolean).join('\n\n').slice(0, maxChatReply) });
            });
          }
        }, async update => {
          if (current) {
            current = { ...current, ...update };
            await updateChatReply(scope, current);
          }
        });
        clearFrame();
        if (job.signal.aborted) throw new Error('Envio interrompido.');
        current = { ...current, ...result };
        await updateChatReply(scope, current);
        publish(current);
      } catch (error) {
        clearFrame();
        if (!current) {
          if (alive.current) files.current = attachments;
          else attachments.forEach(removeAttachment);
          throw error;
        }
        current = { ...current, status: 'error', error: job.signal.aborted ? 'Resposta interrompida. Você pode continuar a conversa.' : messageOf(error) };
        await updateChatReply(scope, current);
        publish(current);
      } finally {
        operation.current = null;
        clearTimeout(timeout);
        if (alive.current) setWorkingId(undefined);
      }
    });
  };

  const selectFiles = (kind: Attachment['kind']) => void run('pick', async () => {
    const picked = await pickAttachments(kind, files.current);
    if (!alive.current) { picked.forEach(removeAttachment); return; }
    files.current = [...files.current, ...picked];
    setDraftFiles(files.current);
  });

  const dictate = async () => {
    if (!dictation || pending.current) return;
    if (listening.current) {
      await dictation.finishDictation().catch(() => undefined);
      return;
    }
    listening.current = true;
    setRecording(true); setError(undefined);
    Keyboard.dismiss();
    try {
      const transcription = await dictation.dictate();
      if (!transcription || !alive.current) return;
      setText(current => [current.trimEnd(), transcription].filter(Boolean).join(' ').slice(0, maxChatText));
      setSpoken(true);
    } catch (error) { if (alive.current) setError(messageOf(error)); }
    finally { listening.current = false; if (alive.current) setRecording(false); }
  };

  const updateReview = (id: number, review?: DraftReview) => setReviews(current => {
    if (review) return { ...current, [id]: review };
    if (!current[id]) return current;
    const next = { ...current };
    delete next[id];
    return next;
  });

  const decideAction = (message: ChatMessage, approval: Approval | null) => {
    const action = message.role === 'assistant' ? pendingAssistantAction(message) : undefined;
    if (!action) return;
    Keyboard.dismiss();
    void run('save', async () => {
      publish(await resolveAssistantAction(scope, message.id, approval, randomUUID()));
      updateReview(message.id);
      if (approval && action.operation !== 'view') await eventSaved();
    });
  };

  return <View style={s.screen}>
    <View style={[s.between, { borderBottomWidth: 1, borderColor: t.border, paddingHorizontal: 12 }]}>
      <View style={{ flex: 1 }}><Txt bold size={13} lines={1}>{accountLabel || 'ChatGPT conectado'}</Txt></View>
      {!busy && !recording && <IconButton icon="settings-outline" label="Gerenciar conta do ChatGPT" onPress={openAccount} />}
      {!!messages?.length && !busy && !recording && !loadingMore &&
        <IconButton icon="trash-outline" label="Apagar conversa" onPress={() => setClear(true)} />}
    </View>
    {!messages ? <View style={s.body}>{error ? <><ErrorLabel message={error} /><Button title="Tentar novamente" onPress={reload} /></> :
      <ActivityIndicator color={t.accent} />}</View> :
      <FlatList ref={history} inverted data={messages} keyExtractor={item => String(item.id)} style={s.screen}
        contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled" initialNumToRender={12}
        ListEmptyComponent={<Card><Txt bold size={19}>O que você quer agendar?</Txt>
          <Txt muted>Ex.: dentista amanhã às 9h, por 45 minutos.</Txt>
          <Txt muted size={12}>Ao enviar, o ChatGPT recebe o texto, anexos escolhidos e contexto desta conversa.</Txt>
        </Card>}
        ListFooterComponent={hasMore ? <Button title="Ver mensagens anteriores" variant="secondary" busy={loadingMore}
          onPress={() => void loadOlder()} /> : undefined}
        renderItem={({ item }) => <ChatBubble message={item} working={workingId === item.id ? stage : undefined}
          disabled={!!busy || recording} calendars={calendars} showImage={setImage} viewEvent={viewEvent}
          review={reviews[item.id]} updateReview={review => updateReview(item.id, review)}
          decideAction={approval => decideAction(item, approval)} />} />}
    {!!messages && <AssistantComposer text={text} files={draftFiles} error={error} sending={busy === 'send'}
      disabled={!!busy || accountMenuOpen} recording={recording} speechSupported={speechSupported}
      onText={value => { setText(value); if (!value.trim()) setSpoken(false); }}
      attach={selectFiles} remove={file => {
        files.current = files.current.filter(item => item.key !== file.key);
        setDraftFiles(files.current); removeAttachment(file);
      }}
      dictate={() => void dictate()} cancelDictation={() => void dictation?.cancelDictation().catch(() => undefined)}
      send={send} stop={() => operation.current?.abort()} />}
    {clear && <ModalCard close={() => setClear(false)}>
      <Txt bold size={18}>Apagar esta conversa?</Txt>
      <Txt muted>O histórico, os anexos e o resumo desta conta serão apagados do aparelho. Eventos já salvos continuam na agenda.</Txt>
      <Button title="Apagar conversa" variant="danger" onPress={() => { setClear(false); void run('clear', async () => {
        (await clearAssistantChat(scope)).forEach(removeAttachment);
        setMessages([]); setHasMore(false); setReviews({});
      }); }} />
      <Button title="Cancelar" variant="secondary" onPress={() => setClear(false)} />
    </ModalCard>}
    {image && <ModalCard close={() => setImage(undefined)}>
      <View style={s.between}><View style={{ flex: 1 }}><Txt bold lines={1}>{image.name}</Txt></View>
        <IconButton icon="close" label="Fechar imagem" onPress={() => setImage(undefined)} /></View>
      <Image source={{ uri: attachmentUri(image) }} accessibilityLabel={image.name} style={{ width: '100%', height: 360 }} resizeMode="contain" />
    </ModalCard>}
  </View>;
}

function ChatBubble({ message, working, disabled, calendars, showImage, viewEvent, decideAction, review, updateReview }: {
  message: ChatMessage; working?: string; disabled: boolean; calendars: Calendar[]; showImage: (file: Attachment) => void;
  viewEvent: (entry: Entry) => void; decideAction: (approval: Approval | null) => void;
  review?: DraftReview; updateReview: (review?: DraftReview) => void;
}) {
  const t = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [showTime, setShowTime] = useState(false);
  const fromUser = message.role === 'user';
  const author = fromUser ? message.dictated ? 'Você · Ditado' : 'Você' : 'ChatGPT';
  const openTime = () => setShowTime(true);
  const interrupted = !fromUser && message.status === 'pending' && !working;
  const details = !fromUser && !!(message.reasoning || message.traces?.length || message.text && (message.error || interrupted));
  const info = fromUser ? undefined : working ?? (!message.text
    ? message.error ?? (interrupted ? 'Resposta interrompida.' : undefined)
    : undefined);
  const action = fromUser ? undefined : message.action ?? pendingAssistantAction(message);

  return <Card style={fromUser ? { alignSelf: 'flex-end', maxWidth: '92%', backgroundColor: t.tint, padding: 11, gap: 7 }
    : { padding: 11, gap: 9 }}>
    {(!!message.text || !!info) && <Pressable onLongPress={openTime} accessibilityLabel={[author, message.text, info].filter(Boolean).join('. ')}
      accessibilityActions={[{ name: 'longpress', label: 'Mostrar horário' }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') openTime(); }}>
      {!!message.text && (fromUser ? <Txt>{message.text}</Txt> : <AssistantText text={message.text} />)}
      {!!info && <View style={[s.row, { marginTop: message.text ? 6 : 0 }]}>
        {working && <ActivityIndicator size="small" color={t.accent} />}
        <Txt muted size={13}>{info}</Txt>
      </View>}
    </Pressable>}
    {fromUser ? message.attachments.map(file => file.kind === 'image' ?
      <Pressable key={file.key} accessibilityRole="button" accessibilityLabel={`Abrir ${file.name}`}
        onPress={() => showImage(file)} onLongPress={openTime}>
        <Image style={{ width: 150, height: 108, borderRadius: 8 }} resizeMode="cover" source={{ uri: attachmentUri(file) }} />
      </Pressable> : <Pressable key={file.key} onLongPress={openTime} style={s.row}>
        <Icon name="document-outline" size={16} /><View style={{ flexShrink: 1 }}><Txt size={13}>{file.name}</Txt></View>
      </Pressable>) : <>
      {details && <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)} style={[s.row, { minHeight: 36 }]}>
        <Icon name={expanded ? 'chevron-down' : 'chevron-forward'} size={15} color={t.accent} />
        <Txt size={13} bold>Detalhes da resposta</Txt>
      </Pressable>}
      {details && expanded && <>
        {!!message.reasoning && <View style={{ gap: 5, padding: 8, borderLeftWidth: 1, borderColor: t.border }}>
          <Txt size={12} bold>Resumo do raciocínio</Txt>
          <AssistantText text={message.reasoning} muted size={12} />
        </View>}
        {message.traces?.map((trace, index) => <ToolLog key={`${trace.name}:${index}`} trace={trace} />)}
        {!!message.text && <ErrorLabel message={message.error} />}
        {!!message.text && interrupted && <Txt muted size={13}>Resposta interrompida.</Txt>}
      </>}
      {!!action && <AssistantActionCard action={action} calendars={calendars} disabled={disabled}
        confirm={decideAction} deny={() => decideAction(null)} viewEvent={viewEvent} review={review} updateReview={updateReview} />}
      {!action && !!message.proposal && <ProposalCard proposal={message.proposal} viewEvent={viewEvent} />}
    </>}
    {showTime && <ModalCard close={() => setShowTime(false)}>
      <View style={s.between}><Txt bold>{author}</Txt>
        <IconButton icon="close" label="Fechar horário da mensagem" onPress={() => setShowTime(false)} /></View>
      <Txt muted>{DateTime.fromMillis(message.at).toFormat("dd/MM/yyyy 'às' HH:mm")}</Txt>
    </ModalCard>}
  </Card>;
}

function AssistantText({ text, size, muted }: { text: string; size?: number; muted?: boolean }) {
  return <Txt size={size} muted={muted}>{text.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) =>
    index % 2 ? <Text key={index} style={{ fontWeight: '700' }}>{part.slice(2, -2)}</Text> : part)}</Txt>;
}

const failureLabels = {
  MISSING_FIELDS: 'Dados faltando',
  INVALID_INPUT: 'Entrada inválida',
  INVALID_ACTION: 'Ação inválida',
  TOOL_RUNTIME: 'Falha interna',
};

function ToolLog({ trace }: { trace: ToolTrace }) {
  const t = useTheme();
  const [showFull, setShowFull] = useState(false);
  const failure = explainToolFailure(trace);
  const fields = trace.input && typeof trace.input === 'object' && !Array.isArray(trace.input) ? Object.entries(trace.input) : undefined;
  const compact = fields?.filter(([, value]) => value !== null && value !== undefined);
  const hasEmptyFields = !!fields && compact?.length !== fields.length;
  const input = !showFull && compact ? Object.fromEntries(compact) : trace.input;
  const json = (value: unknown) => <Text selectable style={{ fontFamily: 'monospace', fontSize: 11, color: t.text }}>
    {JSON.stringify(value, null, 2) ?? 'Sem parâmetros'}
  </Text>;
  return <View style={{ borderColor: t.border, borderWidth: 1, borderRadius: 10, backgroundColor: t.input, padding: 10, gap: 6 }}>
    <View style={s.row}>
      <Icon name={failure ? 'alert-circle-outline' : 'checkmark-circle-outline'} size={17} color={failure ? t.danger : t.accent} />
      <Txt size={13} bold>{failure?.code ? failureLabels[failure.code] : failure ? 'Ferramenta falhou' : 'Proposta pronta'}</Txt>
    </View>
    <Txt size={12} muted>{trace.name}</Txt>
    {failure ? <ErrorLabel message={failure.message} /> : <Txt size={13}>{trace.output.message}</Txt>}
    <Txt size={12} bold>Entrada</Txt>
    {json(input)}
    {hasEmptyFields && <Pressable accessibilityRole="button" onPress={() => setShowFull(value => !value)}>
      <Txt size={12} color={t.accent}>{showFull ? 'Ocultar campos vazios' : 'Mostrar entrada completa'}</Txt>
    </Pressable>}
    <Txt size={12} bold>Saída</Txt>
    {failure?.code && <Txt size={12} muted>{failure.code}</Txt>}
    {json(trace.output)}
  </View>;
}

function ProposalCard({ proposal, viewEvent }: { proposal: Proposal; viewEvent: (entry: Entry) => void }) {
  const entry = proposal.entry;
  const start = DateTime.fromISO(entry.startDay).toFormat('dd/MM/yyyy');
  return <Card style={{ padding: 10, gap: 8 }}>
    <Txt size={13} muted>{proposal.state === 'saved' ? 'Evento salvo no Life' : 'Proposta descartada'}</Txt>
    <Txt bold>{entry.title}</Txt>
    <Txt size={13}>{start} · {entry.allDay ? 'Dia inteiro' : entry.startTime}</Txt>
    {proposal.state === 'saved' && <Button title="Ver na agenda" variant="secondary" onPress={() => viewEvent(entry)} />}
  </Card>;
}
