import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useDecorationRemovals } from '../src/airDomo/useDecorationRemovals';
import { editorBack } from '../src/editor/editorBack';
import { reviewTitles } from '../src/review/review';
import { ReviewScreen } from '../src/review/ReviewScreen';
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
/** Whether a key is for the text being written. */
export const writing = ({ target }: KeyboardEvent) => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && target.type !== 'checkbox';

/** The back button of the browser leaves the editor, as the one of the phone does. */
function useBackButton(open: boolean, leave: () => boolean) {
  const ours = useRef(false);
  useEffect(() => {
    if (!open) return;
    const enter = () => { history.pushState({ editor: true }, ''); ours.current = true; };
    enter();
    // Asking about what was not saved, it is still there to be left again.
    const back = () => { ours.current = false; if (!leave()) enter(); };
    addEventListener('popstate', back);
    return () => {
      removeEventListener('popstate', back);
      if (ours.current && (history.state as { editor?: boolean } | null)?.editor) history.back();
      ours.current = false;
    };
  }, [open, leave]);
}

type ReviewedAlarms = { /** The list a review of alarms goes through. */ alarmsError?: string; retryAlarms: () => void };

/** The editor, or the review, at the right of the window and over the screen, which stays as it was. A click outside or Esc closes it, once nothing would be lost. */
export function EditorPanel({ editing: { open, calendars, allCalendars, review, defaults, actions, write, saved }, revision, alarmsError, retryAlarms }: { editing: Editing; revision: number } & ReviewedAlarms) {
  const t = useTheme();
  const { width: whole, height } = useArea();
  const width = whole - panelWidth < beside ? whole : panelWidth;
  const { editor, close, covered } = open;
  const { session, close: closeReview, previous, next } = review;
  const reviewing = !!session;
  /** Whether it left at once. Closing an item of the review goes to the next one: to leave it, the review itself closes. */
  const leave = useCallback(() => {
    const exit = reviewing ? closeReview : undefined;
    const asks = !!editorBack.current?.(exit);
    if (!asks) (exit ?? close)();
    return !asks;
  }, [reviewing, closeReview, close]);
  useBackButton(covered, leave);
  const { item } = review;
  const panel = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!covered) return;
    const press = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || dialogOpen()) return;
      if (event.key === 'Escape') { leave(); return; }
      const inTitle = event.target instanceof HTMLInputElement && event.target.ariaLabel === 'Título';
      const step = !reviewing || writing(event) || event.ctrlKey || event.metaKey || event.altKey ? undefined
        : event.key === 'ArrowRight' && item ? next : event.key === 'ArrowLeft' && session!.index > 0 ? previous : undefined;
      if (step) { event.preventDefault(); if (!editorBack.current?.(step)) step(); return; }
      const loose = reviewing && !writing(event) && !(event.target as HTMLElement).closest('[role], a');
      if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || !inTitle && !loose) return;
      event.preventDefault();
      save();
    };
    const save = () => [...(panel.current as unknown as HTMLElement).querySelectorAll<HTMLElement>('[data-testid="primary"]:not([aria-disabled="true"])')].at(-1)?.click();
    // Heard first: a button with the focus takes every Enter to itself.
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter' && event.key.toLowerCase() !== 's' || event.isComposing || dialogOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      save();
    };
    addEventListener('keydown', press);
    addEventListener('keydown', shortcut, true);
    return () => { removeEventListener('keydown', press); removeEventListener('keydown', shortcut, true); };
  }, [covered, reviewing, session, item, next, previous, leave]);
  if (!editor && !session) return null;
  const title = session ? reviewTitles[session.screen] : editor!.type === 'calendar' ? 'Configurar agenda' : editor!.type === 'alarm' || editor!.value.kind === 'alarm' ? 'Despertador' : 'Compromisso';
  return <View style={StyleSheet.absoluteFill}>
    <Pressable accessible={false} tabIndex={-1} onPress={() => leave()} style={[StyleSheet.absoluteFill, { backgroundColor: '#090d1240' }]} />
    <View ref={panel} role="region" aria-label={title} style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width, backgroundColor: t.background,
      borderLeftWidth: 1, borderColor: t.border, boxShadow: '0 0 28px #0003' }}>
      <View style={[s.row, { gap: 6, minHeight: 56, paddingLeft: 16, paddingRight: 8, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
        <View style={s.screen}><Txt size={18} bold header>{title}</Txt></View>
        <IconButton icon="close" label="Fechar" onPress={() => leave()} />
      </View>
      <Area value={{ width, height: height - 56, scale: 1, fontScale: 1 }}>
        <ScreenBoundary key={session ? 'review' : editor!.type}>{session ? <ReviewScreen review={review} context={open.context} records={actions.records} edits={actions.edits} keepDraft={open.draft.keep}
          calendars={calendars} revision={revision} defaults={defaults} alarmsError={alarmsError} retryAlarms={retryAlarms} />
          : <EditorScreen open={open} calendars={editor!.type === 'calendar' ? allCalendars : calendars} revision={revision} defaults={defaults} write={write} actions={actions} saved={saved} />}</ScreenBoundary>
      </Area>
    </View>
  </View>;
}

/** A window that opens by itself waits for the ones the screens have open. */
function AfterOthers({ children }: { children: ReactNode }) {
  const [free, setFree] = useState(false);
  useEffect(() => {
    if (free) return;
    const timer = setInterval(() => { if (!dialogOpen()) setFree(true); }, 300);
    return () => clearInterval(timer);
  }, [free]);
  return free && children;
}

/** What comes over every screen while something is being changed. */
export function EditingLayer({ editing, revision, busy, inLife, ...alarms }: ReviewedAlarms & { editing: Editing; revision: number;
  /** Another window is open: the question about the draft waits. */
  busy: boolean; /** One of the screens of the Life is on view: only there it asks about a decoration deleted in Google. */ inLife: boolean }) {
  const { open, notice, notify, tell, quickAlarm, actions } = editing;
  const removedDecoration = useDecorationRemovals({ version: revision, settle: actions.records.settleDecoration, notify });
  const undo = notice?.undo;
  const undoFailed = useCallback(() => tell('Não foi possível desfazer. Confira como ficou.'), [tell]);
  useEffect(() => {
    if (!undo) return;
    const press = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z' || writing(event) || dialogOpen()) return;
      event.preventDefault();
      notify(undefined);
      void undo().catch(undoFailed);
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [undo, notify, undoFailed]);
  return <>
    <EditorPanel editing={editing} revision={revision} {...alarms} />
    {quickAlarm && <QuickAlarmDialog {...quickAlarm} />}
    {notice && <View style={{ position: 'absolute', left: 0, bottom: 0, width: 460, maxWidth: '100%' }}>
      <AlarmNoticeBar notice={notice} bottom={16} close={() => notify(undefined)} undoFailed={undoFailed} /></View>}
    {!open.covered && !busy && !quickAlarm && !notice && (open.draft.dialog || inLife && removedDecoration && <AfterOthers>{removedDecoration}</AfterOthers>)}
  </>;
}
