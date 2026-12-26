import { useEffect, useRef, useState } from 'react';
import { FlatList, Image, Keyboard, Pressable, ScrollView, View } from 'react-native';
import { restoreSavedAlarm, restoreSavedAlarms } from '../../core/alarms/alarms';
import { alarmSource, eventAlarms, type Calendar, type Entry } from '../../core/model';
import {
  assistantCostRecord, chatCost, clearAssistantChat, loadAssistantRecords, resolveAssistantBatch, readChatPage, restartChatTurn, startChatTurn, undoApproval,
} from '../../core/storage';
import { device } from '../../core/device';
import { sameValue } from '../../core/model/joinEdits';
import { errorMessage } from '../../core/shared/text';
import { onComputer } from '../shared/pointer';
import { useStableCallback } from '../shared/useStableCallback';
import { Button, Card, ConfirmDialog, Icon, LoadState, ModalCard, Txt, s, useTheme } from '../ui';
import { AssistantComposer } from './AssistantComposer';
import type { Approval } from '../../core/assistant/actions';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { approveAction } from '../../core/assistant/approveAction';
import { attachmentUri, followGivenFiles, pickDocuments, pickPhotos, type PickProgress, removeAttachment } from './attachments';
import { changeDraft, chatDraft, openDraft, useChatDraft } from './chatDraft';
import { answeredElsewhere, canAskAgain, emptyDraft, pendingAssistantAction, type Attachment, type CardDraft, type ChatDraft, type ChatMessage, type ChatScope } from '../../core/assistant/history';
import { readApiKey, removeApiKey } from '../../core/assistant/keys';
import { effortLabel, shortModel } from '../../core/assistant/models';
import { openRouterAccount } from '../../core/assistant/openrouter';
import { currentMessage, liveAnswer, runAnswer, useLiveAnswer, watchAnswers } from './liveAnswers';
import { formatCost } from '../../core/assistant/prices';
import { answerTurn } from '../../core/assistant/turn';
import { bringRingsBack, editsOf, keepingRings } from '../../core/assistant/undo';
import { lifeIcon } from '../ui/lifeIcon';
import { useDictation } from './useDictation';
import { readSettings, saveSettings, type AssistantSettings } from '../../core/assistant/settings';
import { CostControl } from './AssistantCosts';
import { AssistantSettingsModal, KeySetup } from './AssistantSettings';
import { limitBlockMessage, limitStatuses, readLimits } from '../../core/assistant/limits';
import { ChatBubble } from './AssistantMessage';

type ChatProps = { calendars: Calendar[]; eventSaved: () => void | Promise<void>; viewEvent: (entry: Entry) => void;
  /** Makes an edit keeping how the rings it takes away come back. */
  editingRings: AlarmActions['editingRings'];
  /** Goes up when something may have come from the other device. */
  news: number };

/** An alarm changed by an approval is on again, also for a ring dismissed in its notification. */
async function restoreChangedAlarms(message: ChatMessage) {
  if (message.role !== 'assistant') return;
  for (const { before, entry, outcome } of message.batch?.items ?? []) {
    if (before && outcome?.state === 'applied') await restoreSavedAlarms(before, entry);
  }
  const { kind, operation, changes, result } = message.action ?? {};
  if (operation !== 'edit' || (kind === 'alarm' ? changes?.skipDay || changes?.enabled === false : !changes?.wake && changes?.alarmOffset == null)) return;
  for (const entry of result?.entries ?? []) for (const alarm of eventAlarms(entry)) await restoreSavedAlarm(alarmSource(entry, alarm));
}

export function Assistant({ profile, ...chatProps }: ChatProps & { profile: string }) {
  const [hasKey, setHasKey] = useState<boolean>();
  const [settings, setSettings] = useState<AssistantSettings>();
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const saving = useRef(0);
  useEffect(() => {
    let active = true;
    const before = saving.current;
    setError(undefined);
    void Promise.all([readApiKey(profile), readSettings(profile)]).then(([key, saved]) => {
      if (!active) return;
      setHasKey(!!key);
      // One made here meanwhile is newer.
      if (saving.current === before) setSettings(current => sameValue(current, saved) ? current : saved);
    }, () => { if (active) setError('Não consegui abrir as configurações do Assistente.'); });
    return () => { active = false; };
  }, [profile, attempt, chatProps.news]);

  if (hasKey === undefined || !settings) return <LoadState error={error} retry={() => setAttempt(value => value + 1)} />;
  if (!hasKey) return <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
    <Card><KeySetup profile={profile} saved={() => setHasKey(true)} /></Card>
  </ScrollView>;
  const change = (next: AssistantSettings) => {
    saving.current++;
    setSettings(next);
    void saveSettings(profile, next, settings).catch(() => setError('Não consegui salvar a escolha do modelo.'));
  };
  return <View style={s.screen}>
    <Chat key={profile} scope={{ profile, account: openRouterAccount, tab: device.tab }} settings={settings} {...chatProps}
      openSettings={() => setShowSettings(true)} settingsOpen={showSettings} />
    {showSettings && <AssistantSettingsModal profile={profile} account={openRouterAccount} settings={settings} change={change} close={() => setShowSettings(false)}
      removeKey={async () => { await removeApiKey(profile); setShowSettings(false); setHasKey(false); }} />}
  </View>;
}

const messageOf = (error: unknown) => errorMessage(error, 'Não foi possível concluir esta ação.');
/** Dictated words go after what was already written. */
const joined = (text: string, said: string) => [text.trimEnd(), said].filter(Boolean).join(' ');
const newFirst = (data: ChatMessage[], message: ChatMessage) => {
  const index = data.findIndex(item => item.id === message.id);
  if (index < 0) return [message, ...data];
  return data.map(item => item.id === message.id ? message : item);
};

function Chat({ scope, settings, calendars, eventSaved, viewEvent, editingRings, news, openSettings, settingsOpen }: ChatProps & {
  scope: ChatScope; settings: AssistantSettings; openSettings: () => void; settingsOpen: boolean;
}) {
  const t = useTheme();
  const [messages, setMessages] = useState<ChatMessage[]>();
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const live = useLiveAnswer(scope.profile);
  const draft = useChatDraft(scope) ?? emptyDraft;
  const { text, attachments } = draft;
  const write = (change: Partial<ChatDraft>) => changeDraft(scope, current => ({ ...current, ...change }));
  const speech = useDictation(heard => changeDraft(scope, current => ({ ...current, text: joined(current.text, heard), dictated: true })));
  const [busy, setBusy] = useState<'send' | 'pick' | 'save' | 'clear'>();
  const [error, setError] = useState<string>();
  const [clear, setClear] = useState(false);
  const [viewer, setViewer] = useState<{ photos: Attachment[]; index: number }>();
  const [preparing, setPreparing] = useState<{ done: number; total: number }>();
  const [spent, setSpent] = useState<{ total: number; unknown: number }>();
  const [showCosts, setShowCosts] = useState(false);
  const alive = useRef(false);
  const pending = useRef(false);
  const history = useRef<FlatList<ChatMessage>>(null);
  const pageLoading = useRef(false);
  const { profile, account } = scope;

  const readCost = () => void chatCost({ profile, account }, liveAnswer(profile).running?.reply.id).then(cost => { if (alive.current) setSpent(cost); }, () => undefined);
  const reload = () => {
    setError(undefined);
    void Promise.all([readChatPage({ profile, account }), openDraft({ profile, account })]).then(([page]) => {
      if (!alive.current) return;
      setMessages(page.messages); setHasMore(page.hasMore);
    }).catch(error => { if (alive.current) setError(messageOf(error)); });
  };

  useEffect(() => {
    alive.current = true;
    reload();
    const leave = watchAnswers(profile);
    return () => { alive.current = false; leave(); };
  }, [profile, account]);
  const answeringId = live.running?.reply.id;
  useEffect(readCost, [profile, account, answeringId]);
  // Coming back while a message was being saved finds its answer on the way and not yet on the page.
  const missing = answeringId !== undefined && !!messages && !messages.some(message => message.id === answeringId);
  useEffect(() => { if (missing) reload(); }, [missing]);

  /** The other device wrote in the conversation, or decided something of it: what is shown is read again as far back as it goes. */
  const stale = useRef(false);
  const readAgain = useStableCallback(async () => {
    if (!messages) return;
    // What is being done here comes first; its end reads it.
    stale.current = pending.current || pageLoading.current;
    if (stale.current) return;
    const oldest = messages.at(-1)?.id ?? 0;
    try {
      let page = await readChatPage(scope);
      const found = [...page.messages];
      while (page.hasMore && found.at(-1)!.id > oldest) {
        page = await readChatPage(scope, found.at(-1)!.id);
        found.push(...page.messages);
      }
      if (!alive.current) return;
      if (pending.current || pageLoading.current) { stale.current = true; return; }
      setMessages(found); setHasMore(page.hasMore);
      readCost();
    } catch { /* What is on screen stays, until something else comes. */ }
  });
  useEffect(() => { void readAgain(); }, [news]);
  const caughtUp = () => { if (stale.current && alive.current) void readAgain(); };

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
    finally { pageLoading.current = false; if (alive.current) setLoadingMore(false); caughtUp(); }
  };

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (pending.current || liveAnswer(profile).running || speech.recording) return;
    pending.current = true;
    setBusy(kind); setError(undefined);
    try { await work(); }
    catch (error) { if (alive.current) setError(messageOf(error)); }
    finally { pending.current = false; if (alive.current) setBusy(undefined); caughtUp(); }
  };

  const publish = (message: ChatMessage) => {
    if (alive.current) setMessages(current => newFirst(current ?? [], message));
  };

  /** The usage limits are checked before asking; an answer under way is never cut. */
  const checkLimits = async () => {
    const [limits, record] = await Promise.all([readLimits(profile), assistantCostRecord(scope)]);
    const blocked = limitBlockMessage(limitStatuses(record, limits, Date.now()), Date.now());
    if (blocked) throw new Error(blocked);
  };

  const send = (spokenText?: string) => {
    const body = (spokenText ?? text).trim();
    if (!messages || (body === '' && !attachments.length)) return;
    // What was dictated stays in the field until it goes out, so a limit or a failure never loses it.
    if (spokenText !== undefined) void write({ text: body, dictated: true });
    if (!onComputer) Keyboard.dismiss();
    void run('send', async () => {
      await checkLimits();
      const { attachments, dictated } = chatDraft(scope)!;
      const turn = await startChatTurn(scope, { role: 'user', text: body, attachments, ...(dictated ? { dictated } : {}) });
      void write({ text: '', dictated: undefined, attachments: [] });
      if (alive.current) {
        setMessages(previous => [turn.pending, turn.sent, ...(previous ?? [])]);
        requestAnimationFrame(() => history.current?.scrollToOffset({ offset: 0, animated: true }));
      }
      await runAnswer(scope, turn, answerTurn);
    });
  };

  const askAgain = (message: ChatMessage) => void run('send', async () => {
    await checkLimits();
    const turn = await restartChatTurn(scope, message.id);
    dropCard(message.id);
    publish(turn.pending);
    await runAnswer(scope, turn, answerTurn);
  });

  const takeFiles = (pick: (existing: Attachment[], progress: PickProgress) => Promise<Attachment[]>) => void run('pick', async () => {
    try {
      const picked = await pick(attachments, (done, total) => { if (alive.current) setPreparing({ done, total }); });
      await changeDraft(scope, current => ({ ...current, attachments: [...current.attachments, ...picked] }));
    } finally {
      if (alive.current) setPreparing(undefined);
    }
  });

  const selectFiles = (kind: Attachment['kind']) => takeFiles((existing, progress) => kind === 'image' ? pickPhotos(progress) : pickDocuments(existing));
  const takeGiven = useStableCallback(takeFiles);
  useEffect(() => followGivenFiles(takeGiven), []);

  const dictate = async () => {
    if (pending.current || liveAnswer(profile).running) return;
    setError(undefined);
    Keyboard.dismiss();
    try {
      const said = await speech.listen();
      if (!said) return;
      const combined = joined(text, said.text);
      if (said.send) send(combined);
      else void write({ text: combined, dictated: true });
    } catch (error) { if (alive.current) setError(messageOf(error)); }
  };

  const changeCard = (id: number, card: CardDraft) => void changeDraft(scope, current => ({ ...current, cards: { ...current.cards, [id]: card } }));
  const dropCard = (id: number) => {
    if (chatDraft(scope)?.cards[id]) void changeDraft(scope, ({ cards: { [id]: _decided, ...cards }, ...current }) => ({ ...current, cards }));
  };

  const settle = (resolved: ChatMessage) => { publish(resolved); dropCard(resolved.id); };

  const decideAction = (message: ChatMessage, approval: Approval | null) => {
    const action = message.role === 'assistant' ? pendingAssistantAction(message) : undefined;
    if (!action) return;
    Keyboard.dismiss();
    void run('save', async () => {
      const id = approval?.targetId;
      const target = id && action.operation !== 'view' ? (await loadAssistantRecords([id])).get(id)?.entry : undefined;
      await keepingRings(editsOf({ action }, [0], target, approval ?? undefined), editingRings, async () => {
        const resolved = await approveAction(scope, message.id, approval);
        settle(resolved);
        await restoreChangedAlarms(resolved);
        if (approval && action.operation !== 'view') await eventSaved();
        return resolved;
      });
    });
  };

  const decideBatch = (message: ChatMessage, approved: number[] | null) => {
    if (message.role !== 'assistant' || message.batch?.state !== 'pending') return;
    Keyboard.dismiss();
    const { batch } = message;
    void run('save', async () => { await keepingRings(editsOf({ batch }, approved ?? []), editingRings, async () => {
      const resolved = await resolveAssistantBatch(scope, message.id, approved);
      settle(resolved);
      await restoreChangedAlarms(resolved);
      if (approved && resolved.role === 'assistant' && resolved.batch?.items.some(item => item.outcome?.state === 'applied')) await eventSaved();
      return resolved;
    }); });
  };

  const undo = (message: ChatMessage) => void run('save', async () => {
    const undone = await undoApproval(scope, message.id);
    publish(undone);
    await eventSaved();
    await bringRingsBack(undone);
  });

  // Stable identities let every bubble but the one being streamed skip rendering on each frame of an answer.
  const showImage = useStableCallback((photos: Attachment[], index: number) => setViewer({ photos, index }));
  const stableDecideAction = useStableCallback(decideAction);
  const stableDecideBatch = useStableCallback(decideBatch);
  const stableChangeCard = useStableCallback(changeCard);
  const stableUndo = useStableCallback(undo);
  const stableAskAgain = useStableCallback(askAgain);

  const answering = busy === 'send' || !!live.running;
  const blocked = !!busy || answering;
  const locked = blocked || speech.recording;
  const modelEffort = settings.chat.effort ? effortLabel[settings.chat.effort] : 'Padrão do modelo';
  return <View style={s.screen}>
    <View style={[s.between, { gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderColor: t.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Modelo ${shortModel(settings.chat.id)}, raciocínio ${modelEffort}`}
        accessibilityHint="Trocar o modelo, o nível de raciocínio ou a chave" disabled={locked} onPress={openSettings} android_ripple={{ color: t.tint }}
        style={[s.row, { flexShrink: 1, gap: 8, minHeight: 40, paddingLeft: 6, paddingRight: 12, borderRadius: 20, backgroundColor: t.alt, opacity: locked ? 0.6 : 1 }]}>
        <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
          <Icon name="sparkles" size={15} color={t.accent} /></View>
        <View style={{ flexShrink: 1 }}><Txt bold size={13} lines={1}>{shortModel(settings.chat.id)}</Txt>
          <Txt muted size={11} lines={1}>{modelEffort}</Txt></View>
        <Icon name="chevron-down" size={14} color={t.muted} />
      </Pressable>
      {!!spent && (spent.total > 0 || spent.unknown > 0) && <Pressable accessibilityRole="button"
        accessibilityLabel={`Custo desta conversa: ${formatCost(spent.total)}${spent.unknown ? ', parcial' : ''}`} accessibilityHint="Abrir o controle de custos"
        onPress={() => { readCost(); setShowCosts(true); }} hitSlop={6} style={{ alignItems: 'flex-end', flexShrink: 0 }}>
        <Txt bold size={13}>{formatCost(spent.total)}</Txt>
        <Txt muted size={11}>{spent.unknown ? 'conversa · parcial' : 'nesta conversa'}</Txt>
      </Pressable>}
      {!!messages?.length && !locked && !loadingMore && !messages.some(message => answeredElsewhere(message)) &&
        <Pressable accessibilityRole="button" accessibilityLabel="Nova conversa" onPress={() => setClear(true)} android_ripple={{ color: t.tint }}
          style={[s.row, { gap: 6, minHeight: 40, paddingHorizontal: 12, borderRadius: 20 }]}>
          <Icon name="create-outline" size={18} color={t.accent} /><Txt bold size={13} color={t.accent}>Nova</Txt>
        </Pressable>}
    </View>
    {!messages ? <LoadState error={error} retry={reload} /> : !messages.length && !hasMore ?
      // The welcome stays out of the inverted chat list, which would draw it upside down.
      <ScrollView style={s.screen} contentContainerStyle={{ flexGrow: 1, padding: 12 }} keyboardShouldPersistTaps="handled">
        <Welcome />
      </ScrollView> :
      <FlatList ref={history} inverted data={messages} keyExtractor={item => String(item.id)} style={s.screen}
        contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled" initialNumToRender={12}
        ListFooterComponent={hasMore ? <Button title="Ver mensagens anteriores" variant="secondary" busy={loadingMore}
          onPress={() => void loadOlder()} /> : undefined}
        renderItem={({ item, index }) => {
          const message = currentMessage(item, live);
          return <ChatBubble message={message} working={answeringId === item.id ? live.running!.stage : undefined}
            disabled={locked} calendars={calendars} showImage={showImage} viewEvent={viewEvent}
            askAgain={index === 0 && canAskAgain(message) ? stableAskAgain : undefined}
            draft={draft.cards[item.id]} changeCard={stableChangeCard} undo={stableUndo} decideAction={stableDecideAction} decideBatch={stableDecideBatch} />;
        }} />}
    {!!messages && <AssistantComposer text={text} files={attachments} error={error} sending={answering}
      disabled={blocked || settingsOpen || !messages} recording={speech.recording} speechSupported={speech.supported}
      onText={value => void write(value.trim() ? { text: value } : { text: value, dictated: undefined })}
      attach={selectFiles} preparing={preparing} remove={removed => {
        const keys = new Set(removed.map(file => file.key));
        void changeDraft(scope, current => ({ ...current, attachments: current.attachments.filter(item => !keys.has(item.key)) }))
          .then(() => removed.forEach(removeAttachment));
      }}
      heard={speech.heard} level={speech.level} dictate={() => { if (speech.recording) speech.finish(false); else void dictate(); }}
      sendDictation={() => speech.finish(true)} cancelDictation={speech.cancel}
      send={() => send()} stop={() => live.running?.stop()} />}
    {clear && <ConfirmDialog title="Começar uma nova conversa?" confirmLabel="Apagar e começar" danger icon="create-outline"
      description={`O histórico, os anexos e o resumo desta conversa serão apagados ${onComputer ? 'daqui e do celular' : 'do aparelho'}. Eventos já salvos continuam na agenda.`}
      close={() => setClear(false)} confirm={() => void run('clear', async () => {
        (await clearAssistantChat(scope)).forEach(removeAttachment);
        void write({ cards: {} });
        setMessages([]); setHasMore(false); setSpent({ total: 0, unknown: 0 });
      })} />}
    {showCosts && <CostControl scope={scope} close={() => setShowCosts(false)} />}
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

/** The empty chat: only the Life icon and the question, in the middle, as in the Claude app. */
function Welcome() {
  return <View accessible accessibilityRole="header" accessibilityLabel="Como posso ajudar?"
    style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingVertical: 24 }}>
    <Image source={lifeIcon} style={{ width: 56, height: 56, borderRadius: 14 }} accessible={false} />
    <Txt bold size={24}>Como posso ajudar?</Txt>
  </View>;
}
