import { useCallback, useEffect, useState } from 'react';
import { Button, ModalCard, Txt } from '../ui';
import { draftText, type EditorDraft, keepEditorDraft, leavingDraft, openEditorDraft } from '../../core/editor/editorDraft';

/**
 * Offers, as the app opens, what was left in an editor. Until the user answers, no other editor keeps its draft over that one:
 * `keep` is not there. The question waits while something else `covered` the screen, as an alarm just tapped. What the open editor
 * saves or deletes goes through `leaving`.
 */
export function useEditorDraft({ profile, covered, resume, lost }: {
  profile: string; covered: boolean; resume: (draft: EditorDraft) => void;
  /** The record it was about no longer exists. */
  lost: () => void;
}) {
  // Undefined until it is read.
  const [offered, setOffered] = useState<EditorDraft | null>();
  useEffect(() => {
    let current = true;
    void openEditorDraft(profile).then(found => {
      if (!current) return;
      setOffered(found.draft ?? null);
      if (found.lost) lost();
    }, () => { if (current) setOffered(null); });
    return () => { current = false; };
  }, [profile, lost]);
  const keep = useCallback((draft?: EditorDraft) => void keepEditorDraft(profile, draft), [profile]);
  const discard = () => { setOffered(null); keep(); };
  // Read again: the record can have been deleted while the question waited.
  const goOn = async (draft: EditorDraft) => {
    const found = await openEditorDraft(profile).catch(() => ({ draft, lost: false }));
    setOffered(null);
    if (found.draft) resume(found.draft);
    else if (found.lost) lost();
  };
  const leaving = <T,>(change: () => Promise<T>) => offered === null ? leavingDraft(profile, change) : change();
  const dialog = offered && !covered && <ModalCard title="Continuar de onde parou?" icon="create-outline" dismissible={false} close={() => undefined}>
    <Txt muted>{draftText(offered)}</Txt>
    <Button title="Continuar" onPress={() => void goOn(offered)} />
    <Button title="Descartar" variant="secondary" onPress={discard} />
  </ModalCard>;
  return { keep: offered === null ? keep : undefined, leaving, dialog };
}
