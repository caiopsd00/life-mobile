import { randomUUID } from 'expo-crypto';
import type { DraftReview } from './AssistantActionCard';
import { AssistantComposer } from './AssistantComposer';
import type { Approval } from './chatgpt/actions';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Image, Keyboard, Pressable, ScrollView, View } from 'react-native';
import type { Calendar, Entry } from './model';
import { requestChat } from './chatgpt/assistant';
import { attachmentUri, pickDocuments, pickPhotos, removeAttachment } from './chatgpt/attachments';
import { canDictate, dictation } from './chatgpt/dictation';
import { pendingAssistantAction, type Attachment, type ChatMessage, type ChatScope } from './chatgpt/history';
import { chatGptNativeAvailable, connectChatGpt, disconnectChatGpt, readConnections, type ConnectionInfo, type Registration } from './chatgpt/session';
import { readAssistantLookups, saveAssistantLookups } from './chatgpt/readPreference';
import { clearAssistantChat, resolveAssistantAction, resolveAssistantBatch, readChatPage, startChatTurn, updateChatReply } from './storage';
import { errorMessage } from './text';
import { useStableCallback } from './useStableCallback';
import { ChatBubble } from './AssistantMessage';
import { Button, Card, ConfirmDialog, ErrorLabel, Icon, LoadState, ModalCard, Section, Toggle, Txt, s, useTheme, type IconName } from './ui';

type ChatProps = { calendars: Calendar[]; eventSaved: () => void | Promise<void>; viewEvent: (entry: Entry) => void };

export function Assistant({ profile, ...chatProps }: ChatProps & { profile: string }) {
  const t = useTheme();
  const [connection, setConnection] = useState<ConnectionInfo>();
  const [showAccount, setShowAccount] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [lookups, setLookups] = useState(true);
  const operation = useRef<AbortController>(null);

  useEffect(() => { void readAssistantLookups().then(setLookups); }, []);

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
    {account && <Toggle icon="search-outline" label="Permitir que o Assistente consulte minha agenda"
      hint="Ele busca compromissos e despertadores para responder e preparar alterações. Alterar continua exigindo sua aprovação."
      value={lookups} onChange={value => { setLookups(value); void saveAssistantLookups(value).catch(() => setError('Não consegui salvar a preferência.')); }} />}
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

/** A connection with no sign of life for this long is dropped; a long answer that keeps streaming is never cut. */
const silentLimit = 180_000;
const messageOf = (error: unknown) => errorMessage(error, 'Não foi possível concluir esta ação.');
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
  const [viewer, setViewer] = useState<{ photos: Attachment[]; index: number }>();
  const [preparing, setPreparing] = useState<{ done: number; total: number }>();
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
      // No limit on how long an answer takes: only a connection silent for too long is dropped. Each photo
      // adds a few seconds before the first sign of life, while they upload.
      const photoCount = attachments.filter(file => file.kind === 'image').length;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const watch = (ms = silentLimit) => { clearTimeout(timeout); timeout = setTimeout(() => job.abort(), ms); };
      watch(silentLimit + photoCount * 6_000);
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
          watch();
          if (progress.stage === 'retry') {
            clearFrame();
            partialReasoning = '';
            partialText = '';
            if (current) publish(current);
            setStage('Tentando novamente…');
            return;
          }
          if (progress.stage === 'step') {
            clearFrame();
            partialText = '';
            if (current) publish(current);
            setStage('Analisando os resultados…');
            return;
          }
          const label = progress.stage === 'tool' ? progress.label ?? 'Preparando a proposta…' : progress.stage === 'reasoning' ? 'Pensando…' : 'Respondendo…';
          setStage(label);
          if (progress.update && current) {
            current = { ...current, ...progress.update };
            partialReasoning = '';
            publish(current);
          }
          if (progress.text) {
            if (progress.stage === 'reasoning') partialReasoning += progress.text;
            if (progress.stage === 'answer') partialText += progress.text;
            if (frame === undefined) frame = requestAnimationFrame(() => {
              frame = undefined;
              if (current) publish({ ...current, text: partialText,
                reasoning: [current.reasoning, partialReasoning].filter(Boolean).join('\n\n') });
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
    try {
      const picked = kind === 'image'
        ? await pickPhotos((done, total) => { if (alive.current) setPreparing({ done, total }); })
        : await pickDocuments(files.current);
      if (!alive.current) { picked.forEach(removeAttachment); return; }
      files.current = [...files.current, ...picked];
      setDraftFiles(files.current);
    } finally {
      if (alive.current) setPreparing(undefined);
    }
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
      const combined = [text.trimEnd(), transcription].filter(Boolean).join(' ');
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

  const decideBatch = (message: ChatMessage, approved: number[] | null) => {
    if (message.role !== 'assistant' || message.batch?.state !== 'pending') return;
    Keyboard.dismiss();
    void run('save', async () => {
      const resolved = await resolveAssistantBatch(scope, message.id, approved);
      publish(resolved);
      if (approved && resolved.role === 'assistant' && resolved.batch?.items.some(item => item.outcome?.state === 'applied')) await eventSaved();
    });
  };

  // Stable identities let every bubble but the one being streamed skip rendering on each frame of an answer.
  const showImage = useStableCallback((photos: Attachment[], index: number) => setViewer({ photos, index }));
  const stableDecideAction = useStableCallback(decideAction);
  const stableDecideBatch = useStableCallback(decideBatch);
  const stableUpdateReview = useStableCallback(updateReview);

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
    {!messages ? <LoadState error={error} retry={reload} /> :
      <FlatList ref={history} inverted data={messages} keyExtractor={item => String(item.id)} style={s.screen}
        contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled" initialNumToRender={12}
        ListEmptyComponent={<Welcome speech={speechSupported} choose={prompt => { setText(prompt); setSpoken(false); }} />}
        ListFooterComponent={hasMore ? <Button title="Ver mensagens anteriores" variant="secondary" busy={loadingMore}
          onPress={() => void loadOlder()} /> : undefined}
        renderItem={({ item }) => <ChatBubble message={item} working={workingId === item.id ? stage : undefined}
          disabled={locked} calendars={calendars} showImage={showImage} viewEvent={viewEvent}
          review={reviews[item.id]} updateReview={stableUpdateReview} decideAction={stableDecideAction} decideBatch={stableDecideBatch} />} />}
    {!!messages && <AssistantComposer text={text} files={draftFiles} error={error} sending={busy === 'send'}
      disabled={!!busy || accountMenuOpen} recording={recording} speechSupported={speechSupported}
      onText={value => { setText(value); if (!value.trim()) setSpoken(false); }}
      attach={selectFiles} preparing={preparing} remove={removed => {
        const keys = new Set(removed.map(file => file.key));
        files.current = files.current.filter(item => !keys.has(item.key));
        setDraftFiles(files.current); removed.forEach(removeAttachment);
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
    {viewer && <PhotoViewer {...viewer} move={index => setViewer({ ...viewer, index })} close={() => setViewer(undefined)} />}
  </View>;
}

/** Full view of a message's photos, one at a time, with previous and next. */
function PhotoViewer({ photos, index, move, close }: { photos: Attachment[]; index: number; move: (index: number) => void; close: () => void }) {
  const photo = photos[index];
  const many = photos.length > 1;
  return <ModalCard title={many ? `Foto ${index + 1} de ${photos.length}` : 'Foto'} icon="image-outline" close={close}>
    <Image source={{ uri: attachmentUri(photo) }} accessibilityLabel={many ? `Foto ${index + 1} de ${photos.length}` : 'Foto'}
      style={{ width: '100%', height: 420 }} resizeMode="contain" />
    {many && <View style={[s.row, { gap: 8 }]}>
      <View style={{ flex: 1 }}><Button title="Anterior" icon="chevron-back" variant="secondary" disabled={index === 0} onPress={() => move(index - 1)} /></View>
      <View style={{ flex: 1 }}><Button title="Próxima" icon="chevron-forward" variant="secondary" disabled={index === photos.length - 1} onPress={() => move(index + 1)} /></View>
    </View>}
  </ModalCard>;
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
