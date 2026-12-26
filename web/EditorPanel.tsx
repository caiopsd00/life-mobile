import { useCallback, useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { editorBack } from '../src/editor/editorBack';
import { ScreenBoundary } from '../src/workspace/ScreenBoundary';
import { AlarmNoticeBar } from '../src/workspace/AlarmNoticeBar';
import { EditorScreen } from '../src/workspace/EditorScreen';
import { QuickAlarmDialog } from '../src/workspace/QuickAlarmDialog';
import { IconButton, s, Txt, useTheme } from '../src/ui';
import { Area, useArea } from './phone/area';
import type { Editing } from './useEditing';

const panelWidth = 560;
/** With less than this beside the panel, it takes the whole window. */
const beside = 360;
const dialogOpen = () => !!document.querySelector('[aria-modal="true"]');

/** The editor, at the right of the window and over the screen, which stays as it was. A click outside or Esc closes it, once nothing would be lost. */
export function EditorPanel({ editing: { open, calendars, defaults, actions, write, saved }, revision }: { editing: Editing; revision: number }) {
  const t = useTheme();
  const { width: whole, height } = useArea();
  const width = whole - panelWidth < beside ? whole : panelWidth;
  const { editor, close } = open;
  const leave = useCallback(() => { if (!editorBack.current?.()) close(); }, [close]);
  useEffect(() => {
    if (!editor) return;
    const press = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !dialogOpen()) leave(); };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [editor, leave]);
  if (!editor) return null;
  const title = editor.type === 'calendar' ? 'Configurar agenda' : editor.type === 'alarm' || editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso';
  return <View style={StyleSheet.absoluteFill}>
    <Pressable accessible={false} tabIndex={-1} onPress={leave} style={[StyleSheet.absoluteFill, { backgroundColor: '#090d1240' }]} />
    <View role="region" aria-label={title} style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width, backgroundColor: t.background,
      borderLeftWidth: 1, borderColor: t.border, boxShadow: '0 0 28px #0003' }}>
      <View style={[s.row, { gap: 6, minHeight: 56, paddingLeft: 16, paddingRight: 8, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
        <View style={s.screen}><Txt size={18} bold header>{title}</Txt></View>
        <IconButton icon="close" label="Fechar" onPress={leave} />
      </View>
      <Area value={{ width, height: height - 56, scale: 1, fontScale: 1 }}>
        <ScreenBoundary key={editor.type}><EditorScreen open={open} calendars={calendars} revision={revision} defaults={defaults} write={write} actions={actions} saved={saved} /></ScreenBoundary>
      </Area>
    </View>
  </View>;
}

/** What comes over every screen while something is being changed. */
export function EditingLayer({ editing, revision, busy }: { editing: Editing; revision: number;
  /** Another window is open: the question about the draft waits. */
  busy: boolean }) {
  const { open, notice, notify, tell, quickAlarm } = editing;
  return <>
    <EditorPanel editing={editing} revision={revision} />
    {quickAlarm && <QuickAlarmDialog {...quickAlarm} />}
    {notice && <View style={{ position: 'absolute', left: 0, bottom: 0, width: 460, maxWidth: '100%' }}>
      <AlarmNoticeBar notice={notice} bottom={16} close={() => notify(undefined)} undoFailed={() => tell('Não foi possível desfazer. Confira como ficou.')} /></View>}
    {!open.covered && !busy && !quickAlarm && !notice && open.draft.dialog}
  </>;
}
