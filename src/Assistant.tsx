import { randomUUID } from 'expo-crypto';
import { AssistantActionCard, type DraftReview } from './AssistantActionCard';
import { AssistantComposer } from './AssistantComposer';
import type { Approval } from './chatgpt/actions';
import { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, AppState, Easing, FlatList, Image, Keyboard, Pressable, ScrollView, Text, View } from 'react-native';
import type { Calendar, Entry } from './model';
import { requestChat } from './chatgpt/assistant';
import { attachmentUri, pickAttachments, removeAttachment } from './chatgpt/attachments';
import { canDictate, dictation } from './chatgpt/dictation';
import { explainToolFailure, maxChatReply, maxChatText, pendingAssistantAction, type Attachment, type ChatMessage, type ChatScope, type Proposal, type ToolTrace } from './chatgpt/history';
import { chatGptNativeAvailable, connectChatGpt, disconnectChatGpt, readConnections, type ConnectionInfo, type Registration } from './chatgpt/session';
import { clearAssistantChat, resolveAssistantAction, readChatPage, startChatTurn, updateChatReply } from './storage';
import { Button, Card, ConfirmDialog, ErrorLabel, Icon, ModalCard, Section, Txt, s, useTheme, type IconName } from './ui';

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
  if (!chatGptNativeAvailable) return <View style={s.body}><Section title="Assistente do Life"><Txt muted>O chat requer o APK do Life.</Txt></Section></View>;
  const account = connection?.active;
  const accountControls = <>
    {!account && <View style={{ gap: 6 }}>
      <View style={{ width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
        <Icon name="sparkles" size={26} color={t.accent} /></View>
      <Txt bold size={20} header>Assistente do Life</Txt>
      <Txt muted>Conecte sua conta do ChatGPT para criar, encontrar e ajustar compromissos e despertadores conversando.</Txt>
    </View>}
    {account && <View style={[s.row, { gap: 12, padding: 12, borderRadius: 16, backgroundColor: t.alt }]}>
      <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
        <Txt bold color={t.accent}>{(account.email || 'C').slice(0, 1).toUpperCase()}</Txt></View>
      <View style={{ flex: 1, gap: 2 }}><Txt bold lines={1}>{account.email || 'Conta conectada'}</Txt>
        <View style={[s.row, { gap: 5 }]}><View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#4ade80' }} />
          <Txt muted size={12}>Conectada · uso pela franquia do plano</Txt></View></View>
    </View>}
    <ScrollView style={{ maxHeight: 240 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
      {connection?.saved.filter(item => item.id !== account?.id).map((item, index) =>
        <Button key={item.id} title={`Reconectar ${item.email || `conta ${index + 1}`}`} variant="secondary" disabled={busy} onPress={() => connect(item)} />)}
      {account && <Button title="Renovar autorização" icon="refresh-outline" variant="secondary" disabled={busy} onPress={() => connect(account)} />}
      <Button title={connection?.saved.length ? 'Conectar outra conta' : 'Entrar com ChatGPT'} icon={connection?.saved.length ? 'person-add-outline' : 'log-in-outline'}
        busy={busy} onPress={() => connect()} />
      {account && <Button title="Desconectar" icon="log-out-outline" variant="danger" disabled={busy} onPress={() => void run(async () => {
        const revoked = await disconnectChatGpt(profile);
        if (!revoked) setError('Desconectado neste aparelho. Confira a revogação nas conexões do ChatGPT.');
      })} />}
    </ScrollView>
    {busy && <>
      <Txt muted size={13}>Conclua a autorização no navegador e toque em “Voltar ao Life”.</Txt>
      <Button title="Cancelar conexão" variant="secondary" onPress={() => operation.current?.abort()} />
    </>}
    <ErrorLabel message={error} />
  </>;

  return account ? <View style={s.screen}>
    <Chat key={`${profile}:${account.id}`} scope={{ profile, account: account.id }} accountLabel={account.email} {...chatProps}
      openAccount={() => setShowAccount(true)} accountMenuOpen={showAccount} />
    {showAccount && <ModalCard title="Conta do ChatGPT" icon="person-circle-outline" dismissible={!busy}
      close={() => { if (!operation.current) setShowAccount(false); }}>{accountControls}</ModalCard>}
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
  const [heard, setHeard] = useState('');
  const [level, setLevel] = useState(0);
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

  const send = (spokenText?: string) => {
    const body = (spokenText ?? text).trim();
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
        const pair = await startChatTurn(scope, { role: 'user', text: body, attachments, ...(spoken || spokenText !== undefined ? { dictated: true } : {}) });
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

  const sendAfterDictation = useRef(false);
  const dictate = async (thenSend = false) => {
    if (!dictation || pending.current) return;
    if (listening.current) {
      sendAfterDictation.current = thenSend;
      await dictation.finishDictation().catch(() => undefined);
      return;
    }
    listening.current = true;
    sendAfterDictation.current = false;
    setRecording(true); setError(undefined); setHeard(''); setLevel(0);
    Keyboard.dismiss();
    // Show the words as they are recognized, and the voice level, while the user speaks.
    const updates = dictation.addListener?.('onDictation', update => {
      if (!alive.current) return;
      if (update.text !== undefined) setHeard(update.text);
      if (update.level !== undefined) setLevel(update.level);
    });
    let message: string | undefined;
    try {
      const transcription = await dictation.dictate();
      if (!transcription || !alive.current) return;
      const combined = [text.trimEnd(), transcription].filter(Boolean).join(' ').slice(0, maxChatText);
      if (sendAfterDictation.current) message = combined;
      else { setText(combined); setSpoken(true); }
    } catch (error) { if (alive.current) setError(messageOf(error)); }
    finally {
      updates?.remove();
      listening.current = false;
      if (alive.current) { setRecording(false); setHeard(''); setLevel(0); }
    }
    if (message !== undefined && alive.current) send(message);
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

  const locked = !!busy || recording;
  return <View style={s.screen}>
    <View style={[s.between, { gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderColor: t.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Conta do ChatGPT, ${accountLabel || 'conectada'}`} accessibilityHint="Renovar, trocar ou desconectar a conta"
        disabled={locked} onPress={openAccount} android_ripple={{ color: t.tint }}
        style={[s.row, { flexShrink: 1, gap: 8, minHeight: 40, paddingLeft: 4, paddingRight: 12, borderRadius: 20, backgroundColor: t.alt, opacity: locked ? 0.6 : 1 }]}>
        <View style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
          <Txt bold size={13} color={t.accent}>{(accountLabel || 'C').slice(0, 1).toUpperCase()}</Txt></View>
        <View style={{ flexShrink: 1 }}><Txt bold size={13} lines={1}>{accountLabel || 'ChatGPT conectado'}</Txt></View>
        <Icon name="chevron-down" size={14} color={t.muted} />
      </Pressable>
      {!!messages?.length && !locked && !loadingMore &&
        <Pressable accessibilityRole="button" accessibilityLabel="Nova conversa" onPress={() => setClear(true)} android_ripple={{ color: t.tint }}
          style={[s.row, { gap: 6, minHeight: 40, paddingHorizontal: 12, borderRadius: 20 }]}>
          <Icon name="create-outline" size={18} color={t.accent} /><Txt bold size={13} color={t.accent}>Nova</Txt>
        </Pressable>}
    </View>
    {!messages ? <View style={s.body}>{error ? <><ErrorLabel message={error} /><Button title="Tentar novamente" onPress={reload} /></> :
      <ActivityIndicator color={t.accent} />}</View> :
      <FlatList ref={history} inverted data={messages} keyExtractor={item => String(item.id)} style={s.screen}
        contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled" initialNumToRender={12}
        ListEmptyComponent={<Welcome speech={speechSupported} choose={prompt => { setText(prompt); setSpoken(false); }} />}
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
      heard={heard} level={level} dictate={() => void dictate()} sendDictation={() => void dictate(true)}
      cancelDictation={() => void dictation?.cancelDictation().catch(() => undefined)}
      send={() => send()} stop={() => operation.current?.abort()} />}
    {clear && <ConfirmDialog title="Começar uma nova conversa?" confirmLabel="Apagar e começar" danger icon="create-outline"
      description="O histórico, os anexos e o resumo desta conversa serão apagados do aparelho. Eventos já salvos continuam na agenda."
      close={() => setClear(false)} confirm={() => void run('clear', async () => {
        (await clearAssistantChat(scope)).forEach(removeAttachment);
        setMessages([]); setHasMore(false); setReviews({});
      })} />}
    {image && <ModalCard title={image.name} icon="image-outline" close={() => setImage(undefined)}>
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
  const author = fromUser ? message.dictated ? 'Você · Ditado' : 'Você' : 'Assistente';
  const openTime = () => setShowTime(true);
  const interrupted = !fromUser && message.status === 'pending' && !working;
  const details = !fromUser && !!(message.reasoning || message.traces?.length || message.text && (message.error || interrupted));
  const info = fromUser ? undefined : working ?? (!message.text
    ? message.error ?? (interrupted ? 'Resposta interrompida.' : undefined)
    : undefined);
  const action = fromUser ? undefined : message.action ?? pendingAssistantAction(message);

  const body = <>
    {(!!message.text || !!info) && <Pressable onLongPress={openTime} accessibilityLabel={[author, message.text, info].filter(Boolean).join('. ')}
      accessibilityActions={[{ name: 'longpress', label: 'Mostrar horário' }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') openTime(); }}>
      {!!message.text && (fromUser ? <Text selectable style={{ color: t.text, fontSize: 15, lineHeight: 21 }}>{message.text}</Text> : <AssistantText text={message.text} />)}
      {!!info && <View style={[s.row, { marginTop: message.text ? 6 : 0, gap: 8 }]}>
        {working && <Typing />}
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
    {showTime && <ModalCard title={author} icon="time-outline" close={() => setShowTime(false)}>
      <Txt muted>{DateTime.fromMillis(message.at).toFormat("dd/MM/yyyy 'às' HH:mm")}</Txt>
    </ModalCard>}
  </>;
  if (fromUser) return <View style={{ alignSelf: 'flex-end', maxWidth: '86%', gap: 4, alignItems: 'flex-end' }}>
    <View style={{ backgroundColor: t.tint, paddingVertical: 10, paddingHorizontal: 14, gap: 7,
      borderRadius: 20, borderBottomRightRadius: 6 }}>{body}</View>
    {message.dictated && <View style={[s.row, { gap: 4, paddingRight: 6 }]}><Icon name="mic-outline" size={12} color={t.muted} /><Txt size={11} muted>Ditado</Txt></View>}
  </View>;
  return <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
    <View style={{ width: 28, height: 28, marginTop: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
      <Icon name="sparkles" size={15} color={t.accent} /></View>
    <View style={{ flex: 1, gap: 9, paddingTop: 3 }}>{body}</View>
  </View>;
}

const suggestions: { icon: IconName; text: string }[] = [
  { icon: 'calendar-outline', text: 'Marcar dentista amanhã às 9h, por 45 minutos' },
  { icon: 'today-outline', text: 'O que tenho na agenda hoje?' },
  { icon: 'alarm-outline', text: 'Criar um despertador às 6h30 de segunda a sexta' },
  { icon: 'swap-horizontal-outline', text: 'Mudar minha reunião de amanhã para as 15h' },
];

function Welcome({ speech, choose }: { speech: boolean; choose: (prompt: string) => void }) {
  const t = useTheme();
  return <View style={{ gap: 16, paddingVertical: 12 }}>
    <View style={{ gap: 8, alignItems: 'flex-start' }}>
      <View style={{ width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
        <Icon name="sparkles" size={24} color={t.accent} /></View>
      <Txt bold size={22} header>Como posso ajudar?</Txt>
      <Txt muted>Peça em linguagem natural. Antes de salvar, você revisa cada compromisso ou despertador.</Txt>
    </View>
    <View style={{ gap: 8 }}>
      {suggestions.map(item => <Pressable key={item.text} accessibilityRole="button" accessibilityHint="Coloca o exemplo no campo de mensagem"
        onPress={() => choose(item.text)} android_ripple={{ color: t.tint }}
        style={[s.row, { gap: 12, minHeight: 52, paddingHorizontal: 14, borderRadius: 16, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, overflow: 'hidden' }]}>
        <Icon name={item.icon} size={19} color={t.accent} />
        <View style={{ flex: 1 }}><Txt size={14}>{item.text}</Txt></View>
        <Icon name="arrow-up-outline" size={15} color={t.muted} />
      </Pressable>)}
    </View>
    <View style={[s.row, { gap: 6 }]}>
      <Icon name={speech ? 'mic-outline' : 'lock-closed-outline'} size={14} color={t.muted} />
      <View style={{ flex: 1 }}><Txt muted size={12}>{speech ? 'Toque no microfone para falar. O áudio é transcrito no próprio aparelho.'
        : 'Ao enviar, o ChatGPT recebe o texto, os anexos escolhidos e o contexto desta conversa.'}</Txt></View>
    </View>
  </View>;
}

/** Three dots that pulse while the answer is being written. */
function Typing() {
  const t = useTheme();
  const [phase] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(phase, { toValue: 3, duration: 1100, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [phase]);
  return <View style={[s.row, { gap: 4, height: 18 }]}>{[0, 1, 2].map(index => <Animated.View key={index} style={{ width: 7, height: 7, borderRadius: 4,
    backgroundColor: t.accent, opacity: phase.interpolate({ inputRange: [index, index + 0.5, index + 1, 3], outputRange: [0.3, 1, 0.3, 0.3], extrapolate: 'clamp' }) }} />)}</View>;
}

const bold = (text: string) => text.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) =>
  index % 2 ? <Text key={index} style={{ fontWeight: '700' }}>{part.slice(2, -2)}</Text> : part);

/** Answer text with bold and simple lists, which is how the assistant formats its replies. */
function AssistantText({ text, size = 15, muted }: { text: string; size?: number; muted?: boolean }) {
  const t = useTheme();
  const color = muted ? t.muted : t.text;
  const blocks = text.split(/\n{2,}/);
  return <View style={{ gap: 8 }}>{blocks.map((block, index) => {
    const lines = block.split('\n');
    if (lines.every(line => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line))) return <View key={index} style={{ gap: 4 }}>{lines.map((line, row) => {
      const marker = line.match(/^\s*(\d+[.)]|[-*•])\s+/)!;
      return <View key={row} style={{ flexDirection: 'row', gap: 8, paddingLeft: 2 }}>
        <Text style={{ color, fontSize: size, lineHeight: size * 1.45, minWidth: 12 }}>{/\d/.test(marker[1]) ? marker[1] : '•'}</Text>
        <Text style={{ flex: 1, color, fontSize: size, lineHeight: size * 1.45 }}>{bold(line.slice(marker[0].length))}</Text>
      </View>;
    })}</View>;
    return <Text key={index} selectable style={{ color, fontSize: size, lineHeight: size * 1.45 }}>{bold(block)}</Text>;
  })}</View>;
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
