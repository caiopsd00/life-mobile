import { DateTime } from 'luxon';
import { memo, useEffect, useState } from 'react';
import { Animated, Easing, Image, Pressable, Text, View } from 'react-native';
import { device } from '../../core/device';
import type { Calendar, Entry } from '../../core/model';
import { Button, Card, ErrorLabel, Icon, ModalCard, Txt, s, useTheme } from '../ui';
import { AssistantActionCard } from './AssistantActionCard';
import { AssistantBatchCard } from './AssistantBatchCard';
import type { Approval } from '../../core/assistant/actions';
import { attachmentUri } from './attachments';
import {
  answeredElsewhere, explainToolFailure, pendingAssistantAction, type Attachment, type CardDraft, type ChatMessage, type MessageCost, type Proposal, type ToolTrace,
} from '../../core/assistant/history';
import { undoReach } from '../../core/assistant/undo';
import { effortLabel, shortModel, type Effort } from '../../core/assistant/models';
import { formatCost } from '../../core/assistant/prices';

/** One message of the conversation: the user's text and attachments, or the assistant's answer with its details and proposals. */
export const ChatBubble = memo(function ChatBubble({ message, working, disabled, calendars, showImage, viewEvent, decideAction, decideBatch, draft, changeCard, askAgain, undo }: {
  message: ChatMessage; working?: string; disabled: boolean; calendars: Calendar[]; showImage: (photos: Attachment[], index: number) => void;
  viewEvent: (entry: Entry) => void; decideAction: (message: ChatMessage, approval: Approval | null) => void;
  decideBatch: (message: ChatMessage, approved: number[] | null) => void;
  /** What was chosen in this message's card and not decided yet. */
  draft?: CardDraft; changeCard: (id: number, draft: CardDraft) => void;
  undo: (message: ChatMessage) => void;
  /** Asks the same message again, while this is the last answer and it did not come. */
  askAgain?: (message: ChatMessage) => void;
}) {
  const t = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [showTime, setShowTime] = useState(false);
  const fromUser = message.role === 'user';
  const author = fromUser ? message.dictated ? 'Você · Ditado' : 'Você' : 'Assistente';
  const openTime = () => setShowTime(true);
  const elsewhere = answeredElsewhere(message) ? message.role === 'assistant' && message.answering?.place === device.place ? 'Respondendo em outra página do Life…' : `Respondendo no ${device.place === 'phone' ? 'computador' : 'celular'}…` : undefined;
  const interrupted = !fromUser && message.status === 'pending' && !working && !elsewhere;
  const details = !fromUser && !!(message.reasoning || message.traces?.length || message.cost || message.errorDetail || message.text && (message.error || interrupted));
  const info = fromUser ? undefined : working ?? elsewhere ?? (!message.text
    ? message.error ?? (interrupted ? 'Resposta interrompida.' : undefined)
    : undefined);
  const reach = fromUser ? { back: 0, text: undefined } : undoReach(message);
  const action = fromUser ? undefined : message.action ?? pendingAssistantAction(message);
  const photos = fromUser ? message.attachments.filter(file => file.kind === 'image') : [];

  const body = <>
    {(!!message.text || !!info) && <Pressable onLongPress={openTime} accessibilityLabel={[author, message.text, info].filter(Boolean).join('. ')}
      accessibilityActions={[{ name: 'longpress', label: 'Mostrar horário' }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') openTime(); }}>
      {!!message.text && (fromUser ? <Text selectable style={{ color: t.text, fontSize: 15, lineHeight: 21 }}>{message.text}</Text> : <AssistantText text={message.text} />)}
      {!!info && <View style={[s.row, { marginTop: message.text ? 6 : 0, gap: 8 }]}>
        {(working ?? elsewhere) && <Typing />}
        <Txt muted size={13}>{info}</Txt>
      </View>}
    </Pressable>}
    {fromUser ? <>
      {photos.length > 0 && <PhotoGrid photos={photos} open={index => showImage(photos, index)} onLongPress={openTime} />}
      {message.attachments.filter(file => file.kind === 'file').map(file => <Pressable key={file.key} onLongPress={openTime} style={s.row}>
        <Icon name="document-outline" size={16} /><View style={{ flexShrink: 1 }}><Txt size={13}>{file.name}</Txt></View>
      </Pressable>)}
    </> : <>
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
        {!!message.cost && <Txt muted size={12}>{costDetails(message.cost)}</Txt>}
        {!!message.text && <ErrorLabel message={message.error} />}
        {!!message.errorDetail && <Txt muted size={12}>Aviso técnico: {message.errorDetail}</Txt>}
        {!!message.text && interrupted && <Txt muted size={13}>Resposta interrompida.</Txt>}
      </>}
      {!!action && <AssistantActionCard action={action} calendars={calendars} disabled={disabled || !!elsewhere}
        confirm={approval => decideAction(message, approval)} deny={() => decideAction(message, null)} viewEvent={viewEvent} review={draft?.review}
        updateReview={review => changeCard(message.id, { ...draft, review })} />}
      {!!message.batch && <AssistantBatchCard batch={message.batch} calendars={calendars} disabled={disabled || !!working || !!elsewhere}
        unmarked={draft?.unmarked} unmark={unmarked => changeCard(message.id, { ...draft, unmarked })}
        approve={indexes => decideBatch(message, indexes)} deny={() => decideBatch(message, null)} />}
      {!!(reach.back || reach.text) && <View style={{ gap: 6 }}>
        {!!reach.text && <Txt size={12} muted>{reach.text}</Txt>}
        {!!reach.back && <Button title="Desfazer" icon="arrow-undo-outline" variant="secondary" disabled={disabled} onPress={() => undo(message)} />}
      </View>}
      {!action && !!message.proposal && <ProposalCard proposal={message.proposal} viewEvent={viewEvent} />}
      {askAgain && !working && <Button title="Tentar de novo" icon="refresh" variant="secondary" disabled={disabled} onPress={() => askAgain(message)}
        style={{ alignSelf: 'flex-start' }} />}
      {!!message.cost && !working && <Txt muted size={11}>{costLine(message.cost, interrupted)}</Txt>}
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
});

/** Photos of a sent message: one large, or a grid of up to six with the rest counted on the last tile. */
function PhotoGrid({ photos, open, onLongPress }: { photos: Attachment[]; open: (index: number) => void; onLongPress: () => void }) {
  const t = useTheme();
  if (photos.length === 1) {
    return <Pressable accessibilityRole="button" accessibilityLabel="Abrir a foto" onPress={() => open(0)} onLongPress={onLongPress}>
      <Image style={{ width: 180, height: 135, borderRadius: 10 }} resizeMode="cover" source={{ uri: attachmentUri(photos[0]) }} />
    </Pressable>;
  }
  const shown = photos.length > 6 ? photos.slice(0, 6) : photos;
  const extra = photos.length - shown.length;
  const size = photos.length === 2 || photos.length === 4 ? 110 : 76;
  return <View style={[s.wrap, { gap: 4, maxWidth: size === 110 ? 224 : 236 }]}>
    {shown.map((file, index) => {
      const more = extra > 0 && index === shown.length - 1 ? extra + 1 : 0;
      return <Pressable key={file.key} accessibilityRole="button" onPress={() => open(index)} onLongPress={onLongPress}
        accessibilityLabel={more ? `Ver as ${photos.length} fotos, a partir da foto ${index + 1}` : `Abrir a foto ${index + 1} de ${photos.length}`}>
        <Image style={{ width: size, height: size, borderRadius: 8, backgroundColor: t.alt }} resizeMode="cover" source={{ uri: attachmentUri(file) }} />
        {more > 0 && <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.55)',
          alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff', fontSize: 20, fontWeight: '700' }}>+{more}</Text>
        </View>}
      </Pressable>;
    })}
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

const thousands = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const effortName = (effort: string | null) => effort ? effortLabel[effort as Effort] ?? effort : 'padrão do modelo';
/** Under each answer: what it cost, which model answered and at which reasoning level. */
function costLine(cost: MessageCost, interrupted: boolean) {
  const price = cost.total !== null ? `${formatCost(cost.total)}${interrupted ? ' · parcial' : ''}` : cost.known ? `${formatCost(cost.known)} · parcial` : 'Custo indisponível';
  // Of a call lost with the app, nobody knows the model until the next one answers.
  return [price, ...(cost.model ? [shortModel(cost.model), effortName(cost.effort)] : [])].join(' · ');
}
/** In the details: tokens, cache, reasoning, calls and the summary of older messages. */
function costDetails(cost: MessageCost) {
  const { usage } = cost;
  return [
    `Entrada: ${thousands(usage.prompt)} tokens${usage.cached ? ` (${thousands(usage.cached)} do cache)` : ''}`,
    `Saída: ${thousands(usage.completion)} tokens${usage.reasoning ? ` (${thousands(usage.reasoning)} de raciocínio)` : ''}`,
    `${cost.steps} chamada${cost.steps === 1 ? '' : 's'} ao modelo${cost.provider ? ` via ${cost.provider}` : ''}`,
    cost.compaction ? `Resumo do histórico (${shortModel(cost.compaction.model)}${cost.compaction.failed ? ', não concluído' : ''}): ${cost.compaction.cost === null ? 'custo indisponível' : formatCost(cost.compaction.cost)}` : '',
    usage.cost === null ? 'O provedor não informou o preço de alguma chamada.' : '',
  ].filter(Boolean).join('\n');
}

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
      <Txt size={13} bold>{failure?.code ? failureLabels[failure.code] : failure ? 'Ferramenta falhou'
        : /^life\.(search|list_calendars|free_time)$/.test(trace.name) ? 'Consulta feita' : 'Proposta pronta'}</Txt>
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
