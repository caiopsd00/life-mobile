import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { NotifyGuestsDialog, StartOverDialog } from '../editor/EditorDialogs';
import { editingRights } from '../../core/googleCalendar/rights';
import { googleGuestEmails } from '../../core/googleCalendar/update';
import { type Entry, occurrenceStatusKey, repeats } from '../../core/model';
import { guestEmails } from '../../core/model/guests';
import { type RecurringScope, recurringScopes, type Shift } from '../../core/model/recurringEvents';
import { errorMessage } from '../../core/shared/text';
import { Button, Chip, ErrorLabel, ModalCard, RadioRow, s } from '../ui';
import type { Drop } from './DraggableCard';
import type { ShownOccurrence } from './agendaView';

/**
 * Moves a dragged commitment, or only its end, by `shift`; a series says which occurrences move. Without being `sure`, it moves nothing
 * and gives how many days of the series would go back to being like the others, when there are any.
 */
export type MoveEvent = (item: { entry: Entry; day: string; statusKey?: string }, shift: Shift, scope?: RecurringScope, notify?: boolean, sure?: boolean) => Promise<number | void>;

/** The guests Google would e-mail about moving a Google event: everyone but the account that sends. */
const moveAudience = (item: ShownOccurrence) => !item.entry.googleSource ? [] : guestEmails(googleGuestEmails(item.entry.googleDetails?.attendees).join(','))
  .filter(email => email.toLowerCase() !== item.calendar?.googleWriteAccount?.toLowerCase());

/**
 * What follows a drop in the Agenda or the Cronograma, as in calendar apps: a series asks which occurrences move, an
 * event with guests asks whether Google e-mails them, and a failure shows above the view.
 */
export function useMoveFlow(move: MoveEvent) {
  const [scopeFor, setScopeFor] = useState<{ drop: Drop; scope: RecurringScope }>();
  const [notifyFor, setNotifyFor] = useState<{ drop: Drop; scope?: RecurringScope }>();
  const [startOver, setStartOver] = useState<{ days: number; move: () => void }>();
  const [error, setError] = useState<string>();
  const current = useRef(move);
  current.current = move;
  /** Gives whether it moved, once that is known; nothing when it is still to be asked. */
  const apply = useCallback((drop: Drop, scope?: RecurringScope, notify?: boolean, sure?: boolean): Promise<boolean> | undefined => {
    const { item, days, minutes, onlyEnd } = drop;
    setError(undefined);
    if (notify === undefined && moveAudience(item).length) { setNotifyFor({ drop, scope }); return undefined; }
    const from = onlyEnd ? item.end : item.start;
    const far = +from.toLocal().plus({ days, minutes }) - +from;
    return current.current({ entry: item.entry, day: item.day, statusKey: occurrenceStatusKey(item) }, onlyEnd ? { end: far } : far, scope, notify, sure)
      .then(days => { if (days) setStartOver({ days, move: () => void apply(drop, scope, notify, true) }); return !days; })
      .catch((failure: unknown) => { setError(errorMessage(failure, onlyEnd ? 'Não foi possível mudar a duração.' : 'Não foi possível mover o compromisso.')); return false; });
  }, []);
  const request = useCallback((drop: Drop) => {
    if (repeats(drop.item.entry) || drop.item.entry.icalParentId) setScopeFor({ drop, scope: 'this' });
    else return apply(drop);
    return undefined;
  }, [apply]);
  const banner = error && <View style={[s.row, { paddingHorizontal: 12 }]}><ErrorLabel message={error} />
    <Chip text="Fechar" onPress={() => setError(undefined)} /></View>;
  const dialogs = <>
    {scopeFor && <ModalCard title={scopeFor.drop.onlyEnd ? 'Mudar a duração' : 'Mover evento recorrente'} icon="repeat-outline" close={() => setScopeFor(undefined)}>
      <View accessibilityRole="radiogroup">
        {recurringScopes.filter(({ id }) => id !== 'following' || editingRights(scopeFor.drop.item.entry, scopeFor.drop.item.calendar).organizes).map(option => <RadioRow key={option.id} label={option.label} selected={scopeFor.scope === option.id}
          choose={() => setScopeFor({ ...scopeFor, scope: option.id })} />)}
      </View>
      <View style={s.wrap}>
        <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={() => setScopeFor(undefined)} />
        <Button title={scopeFor.drop.onlyEnd ? 'Mudar' : 'Mover'} style={{ flex: 1 }} onPress={() => { setScopeFor(undefined); void apply(scopeFor.drop, scopeFor.scope); }} />
      </View>
    </ModalCard>}
    {startOver && <StartOverDialog days={startOver.days} move={startOver.move} close={() => setStartOver(undefined)} />}
    {notifyFor && <NotifyGuestsDialog about="O Google Agenda pode avisar os participantes sobre o novo horário." emails={moveAudience(notifyFor.drop.item)}
      close={() => setNotifyFor(undefined)} choose={notify => { setNotifyFor(undefined); void apply(notifyFor.drop, notifyFor.scope, notify); }} />}
  </>;
  return { request, banner, dialogs };
}
