import { View } from 'react-native';
import type { Entry } from '../core/model';
import { Assistant } from '../src/assistant/Assistant';
import { Txt } from '../src/ui';
import type { Editing } from './useEditing';
import { type LifeData, write } from './life';
import { loadEntryContext } from './storage';

/** The conversation of the phone, with the same rules: nothing is saved without the user's approval in the card. */
export default function AssistantPage({ data: { state, revision }, editing, open }: { data: LifeData; editing: Editing; open: (entry: Entry) => void }) {
  const profile = state.device?.profile;
  if (!profile) return <View style={{ padding: 24 }}><Txt muted>Para usar o Assistente aqui, abra o Life no celular e entre com a sua conta. Esta tela aparece sozinha depois disso.</Txt></View>;
  /** As it is now, and not as it was when the card was made. */
  const view = async ({ id }: Entry) => {
    const { entry } = await loadEntryContext(id);
    if (entry) open(entry); else editing.tell('Este compromisso não existe mais.');
  };
  return <View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
    <Assistant profile={profile} news={revision} calendars={editing.calendars} editingRings={editing.actions.alarms.editingRings}
      // Already saved: what is on screen is read again, and the phone is asked for a new plan of alerts.
      eventSaved={() => write(async () => undefined)} viewEvent={entry => void view(entry).catch(error => editing.tell((error as Error).message))} />
  </View>;
}
