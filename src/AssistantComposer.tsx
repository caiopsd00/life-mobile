import { useEffect, useState } from 'react';
import { Image, Keyboard, Pressable, TextInput, View } from 'react-native';
import { attachmentUri } from './chatgpt/attachments';
import { maxAttachments, maxChatText, type Attachment } from './chatgpt/history';
import { Button, ErrorLabel, Icon, ModalCard, Txt, s, useTheme, type IconName } from './ui';

type Props = {
  text: string; files: Attachment[]; error?: string; disabled: boolean;
  sending: boolean; recording: boolean; speechSupported: boolean;
  onText: (text: string) => void; attach: (kind: Attachment['kind']) => void;
  remove: (file: Attachment) => void; dictate: () => void; cancelDictation: () => void;
  /** Words recognized so far and the voice level (0 to 1) while dictating. */
  heard: string; level: number; sendDictation: () => void;
  send: () => void; stop: () => void;
};

export function AssistantComposer({ text, files, error, disabled, sending, recording, speechSupported, onText, attach,
  remove, dictate, cancelDictation, heard, level, sendDictation, send, stop }: Props) {
  const t = useTheme();
  const [showSources, setShowSources] = useState(false);
  const [focused, setFocused] = useState(false);
  const canSend = !disabled && (!!text.trim() || files.length > 0);
  return <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, gap: 6, backgroundColor: t.background }}>
    <ErrorLabel message={error} />
    <View style={{ borderRadius: 25, borderWidth: 1, borderColor: focused ? t.accent : t.border,
      backgroundColor: t.surface, padding: 6, gap: 6 }}>
      {!!files.length && <View style={[s.wrap, { paddingHorizontal: 4, paddingTop: 3, gap: 6 }]}>
        {files.map(file => <View key={file.key} style={[s.row, { flexGrow: 1, minWidth: 95, maxWidth: '100%',
          backgroundColor: t.alt, borderRadius: 12, paddingLeft: 6, gap: 5 }]}>
          {file.kind === 'image' ? <Image source={{ uri: attachmentUri(file) }} resizeMode="cover" style={{ height: 30, width: 30, borderRadius: 6 }} />
            : <Icon name="document-text-outline" size={17} color={t.muted} />}
          <View style={{ flex: 1 }}><Txt size={12} lines={1}>{file.name}</Txt></View>
          <RoundControl icon="close" label={`Remover ${file.name}`} disabled={disabled || recording} onPress={() => remove(file)} size={42} />
        </View>)}
      </View>}
      {recording ? <DictationControls typed={text} heard={heard} level={level} finish={dictate} send={sendDictation} cancel={cancelDictation} /> : <View style={[s.row, { alignItems: 'flex-end', gap: 4 }]}>
        <RoundControl icon="add" label="Adicionar foto ou arquivo" disabled={disabled || files.length >= maxAttachments}
          onPress={() => { Keyboard.dismiss(); setShowSources(true); }} filled />
        <TextInput multiline maxLength={maxChatText} value={text} onChangeText={onText}
          editable={!disabled} placeholder="Mensagem para o Assistente" placeholderTextColor={t.muted}
          accessibilityLabel="Mensagem para o Assistente" onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={{ flex: 1, minHeight: 44, maxHeight: 112, fontSize: 15, paddingTop: 11, paddingBottom: 9,
            paddingHorizontal: 4, color: t.text, textAlignVertical: 'top' }} />
        {speechSupported && !sending && !text.trim() && !files.length ? <RoundControl icon="mic" label="Falar mensagem" disabled={disabled} onPress={dictate} filled primary />
          : <>
            {speechSupported && !sending && <RoundControl icon="mic-outline" label="Falar mais" disabled={disabled} onPress={dictate} />}
            <RoundControl icon={sending ? 'stop' : 'arrow-up'} label={sending ? 'Parar resposta' : 'Enviar mensagem'}
              disabled={!sending && !canSend} onPress={sending ? stop : send} filled primary />
          </>}
      </View>}
    </View>
    {showSources && <ModalCard title="Adicionar à mensagem" icon="attach-outline" close={() => setShowSources(false)}>
      <Button title="Fotos" variant="secondary" icon="image-outline" onPress={() => { setShowSources(false); attach('image'); }} />
      <Button title="Arquivos" variant="secondary" icon="folder-open-outline" onPress={() => { setShowSources(false); attach('file'); }} />
    </ModalCard>}
  </View>;
}

const bars = 28;

/** While dictating: the words recognized so far, the voice level and the timer, with cancel, review and send. */
function DictationControls({ typed, heard, level, finish, send, cancel }: {
  typed: string; heard: string; level: number; finish: () => void; send: () => void; cancel: () => void;
}) {
  const t = useTheme();
  const [seconds, setSeconds] = useState(0);
  const [history, setHistory] = useState<number[]>(() => Array(bars).fill(0));
  useEffect(() => {
    const started = Date.now();
    const ticker = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(ticker);
  }, []);
  useEffect(() => { setHistory(current => [...current.slice(1), level]); }, [level]);
  const words = [typed.trim(), heard].filter(Boolean).join(' ');
  return <View style={{ gap: 10, paddingHorizontal: 4, paddingTop: 4 }} accessibilityLiveRegion="polite">
    <View style={{ minHeight: 44, maxHeight: 110, paddingHorizontal: 6, justifyContent: 'center' }}>
      {words ? <Txt size={15} lines={4}>{typed.trim() && <Txt size={15} muted>{typed.trim()} </Txt>}{heard}</Txt>
        : <Txt size={15} muted>Pode falar… o texto aparece aqui.</Txt>}
    </View>
    <View style={[s.row, { gap: 6 }]}>
      <RoundControl icon="close" label="Cancelar ditado" onPress={cancel} filled />
      <View style={[s.row, { flex: 1, gap: 2, height: 32, justifyContent: 'center' }]} accessible accessibilityLabel="Ouvindo">
        {history.map((value, index) => <View key={index} style={{ width: 3, borderRadius: 2, height: 4 + value * 26,
          backgroundColor: t.accent, opacity: 0.35 + 0.65 * (index / bars) }} />)}
      </View>
      <View style={{ minWidth: 38, alignItems: 'center' }}><Txt size={13} muted>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</Txt></View>
      <RoundControl icon="checkmark" label="Parar e revisar o texto" onPress={finish} filled />
      <RoundControl icon="arrow-up" label="Parar e enviar" onPress={send} filled primary />
    </View>
  </View>;
}

function RoundControl({ icon, label, disabled = false, filled, primary, size = 44, onPress }: {
  icon: IconName; label: string; disabled?: boolean; filled?: boolean; primary?: boolean; size?: number; onPress: () => void;
}) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => ({
      width: size, height: size, alignItems: 'center', justifyContent: 'center', borderRadius: size / 2,
      backgroundColor: filled ? primary && !disabled ? t.primary : t.alt : 'transparent', opacity: pressed ? 0.65 : 1,
    })}>
    <Icon name={icon} size={21} color={disabled ? t.muted : primary ? t.onPrimary : t.text} />
  </Pressable>;
}
