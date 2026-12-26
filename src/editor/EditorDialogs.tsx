import { DateTime } from 'luxon';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { type AlarmPause, dayKey, validateAlarmPause } from '../../core/model';
import { maxRangeOccurrences, rangeScope, type RecurringScope, recurringScopes } from '../../core/model/recurringEvents';
import { Button, ConfirmDialog, DateField, ModalCard, RadioRow, s, Txt } from '../ui';

/** The questions asked before a commitment is saved or deleted. */

const People = ({ emails }: { emails: string[] }) => <ScrollView style={{ maxHeight: 150 }} contentContainerStyle={{ gap: 4 }}>
  {emails.map(email => <Txt key={email} size={14}>{email}</Txt>)}
</ScrollView>;

/** Before a new commitment with guests goes to Google. */
export function InviteDialog({ calendar, sender, emails, send, close }: {
  calendar: string; sender: string; emails: string[]; send: (quiet: boolean) => void; close: () => void;
}) {
  return <ModalCard title="Enviar convites pelo Google Agenda?" icon="send-outline" close={close}>
    <Txt size={13} muted>Agenda · {calendar}</Txt>
    <Txt size={13} muted>Conta de envio · {sender}</Txt>
    <People emails={emails} />
    <Button title="Enviar convites" icon="send-outline" onPress={() => send(false)} />
    <Button title="Adicionar sem enviar e-mail" variant="secondary" onPress={() => send(true)} />
    <Button title="Cancelar" variant="secondary" onPress={close} />
  </ModalCard>;
}

/** Google Agenda's question before a change reaches the guests: send them an e-mail or not. */
export function NotifyGuestsDialog({ deleting, about, emails, occurrences, choose, close }: {
  deleting?: boolean; about: string; emails: string[]; occurrences?: number; choose: (notify: boolean) => void; close: () => void;
}) {
  return <ModalCard title={deleting ? 'Enviar e-mail de cancelamento?' : 'Enviar e-mail aos participantes?'} icon="mail-outline" close={close}>
    <Txt size={13} muted>{about}</Txt>
    {!!occurrences && occurrences > 1 && <Txt size={13} muted>
      {`Como cada ocorrência muda à parte no Google, cada participante recebe um e-mail por ocorrência: ${occurrences} e-mails.`}</Txt>}
    <People emails={emails} />
    <Button title={deleting ? 'Excluir e enviar e-mail' : 'Enviar'} variant={deleting ? 'danger' : 'primary'} icon="send-outline" onPress={() => choose(true)} />
    <Button title={deleting ? 'Excluir sem enviar' : 'Não enviar'} variant="secondary" onPress={() => choose(false)} />
    <Button title="Voltar" variant="secondary" onPress={close} />
  </ModalCard>;
}

/** Before a whole Google series goes to another time or day, when Google would take days of it back to being like the others. */
export function StartOverDialog({ days, move, close }: { days: number; move: () => void; close: () => void }) {
  return <ConfirmDialog title="Mover a série inteira?" icon="repeat-outline" confirmLabel="Mover mesmo assim" cancelLabel="Não mover"
    description={`${days === 1 ? '1 dia mudado ou excluído à parte volta' : `${days} dias mudados ou excluídos à parte voltam`} ao padrão da série. O Google Agenda faz isso quando a série muda de hora ou de dia.`}
    confirm={move} close={close} />;
}

/** Deleting a decoration the guest paid for: its money is another matter, and may stay in the domo's revenue. */
export function DecorationRemovalDialog({ choose, close }: { choose: (counted: boolean) => void; close: () => void }) {
  return <ModalCard title="Excluir a decoração?" icon="trash-outline" close={close}>
    <Txt muted>Ela sai da agenda, com os despertadores. A reserva do hóspede não muda. Se você devolveu o dinheiro da decoração, tire também do faturamento.</Txt>
    <Button title="Excluir e tirar do faturamento" variant="danger" onPress={() => choose(false)} />
    <Button title="Excluir e manter no faturamento" variant="danger" onPress={() => choose(true)} />
    <Button title="Cancelar" variant="secondary" onPress={close} />
  </ModalCard>;
}

/** Deleting a repeating alarm along a review: for good, or only until a date, as a pause. */
export function AlarmRemovalDialog({ zone, remove, pause, close }: {
  zone: string; remove: () => void; pause: (pause: AlarmPause, invalid?: string) => void; close: () => void;
}) {
  const [untilDay, setUntilDay] = useState<string>();
  const today = () => dayKey(DateTime.local().setZone(zone));
  const confirm = () => {
    if (untilDay === undefined) { remove(); return; }
    const chosen = { startDay: today(), endDay: untilDay };
    pause(chosen, validateAlarmPause(chosen));
  };
  return <ModalCard title="Excluir despertador recorrente" icon="repeat-outline" close={close}>
    <View accessibilityRole="radiogroup">
      <RadioRow label="Até uma data" selected={untilDay !== undefined} choose={() => setUntilDay(day => day ?? today())} />
      <RadioRow label="Daqui em diante" selected={untilDay === undefined} choose={() => setUntilDay(undefined)} />
    </View>
    {untilDay !== undefined && <>
      <View style={s.row}><DateField label="Até o dia" value={untilDay} change={setUntilDay} /></View>
      <Txt size={12} muted>O despertador fica pausado e volta a tocar depois desse dia.</Txt>
    </>}
    <View style={s.wrap}>
      <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={close} />
      <Button title={untilDay === undefined ? 'Excluir' : 'Pausar'} variant="danger" style={{ flex: 1 }} onPress={confirm} />
    </View>
  </ModalCard>;
}

export type ScopeChoice = { scope: RecurringScope; untilDay?: string };

/** Which occurrences of a series change: this one, the next ones, all of them or those up to a date. */
export function RecurringScopeDialog({ deleting, what, date, notes, choice, change, options, firstDay, countUntil, google, confirm, close }: {
  deleting: boolean; what: string;
  /** The occurrence that was opened. */
  date?: string; notes: string[];
  choice: ScopeChoice; change: (choice: ScopeChoice) => void;
  options: { rangeFirst: boolean; shows: (scope: RecurringScope) => boolean };
  /** The date "until" starts with. */
  firstDay: () => string;
  countUntil: () => number; google: boolean; confirm: () => void; close: () => void;
}) {
  const scopes = options.rangeFirst ? [rangeScope, ...recurringScopes] : [...recurringScopes, rangeScope];
  const title = deleting ? 'Excluir' : 'Salvar';
  const until = () => {
    const count = countUntil();
    const limit = google && count > maxRangeOccurrences ? ` No Google, o limite é de ${maxRangeOccurrences} por vez.` : '';
    return `${count === 1 ? '1 ocorrência' : `${count} ocorrências`} da série neste período, além das que você já mudou à parte.${limit} Depois desse dia, a série continua como está.`;
  };
  return <ModalCard title={`${title} ${what} recorrente`} icon="repeat-outline" close={close}>
    {date && <Txt size={13} muted>{DateTime.fromISO(date).toFormat('dd/MM/yyyy')}</Txt>}
    {notes.map(note => <Txt key={note} size={12} muted>{note}</Txt>)}
    <View accessibilityRole="radiogroup">
      {scopes.filter(({ id }) => options.shows(id)).map(({ id, label }) => <RadioRow key={id} label={label} selected={choice.scope === id}
        choose={() => change({ scope: id, untilDay: choice.untilDay ?? firstDay() })} />)}
    </View>
    {choice.scope === 'until' && <>
      {/* A date field fills its row; alone in a column it would collapse under the text below. */}
      <View style={s.row}><DateField label="Até o dia" value={choice.untilDay ?? ''} change={untilDay => change({ ...choice, untilDay })} /></View>
      <Txt size={12} muted>{until()}</Txt>
    </>}
    <View style={s.wrap}>
      <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={close} />
      <Button title={title} variant={deleting ? 'danger' : 'primary'} style={{ flex: 1 }} onPress={confirm} />
    </View>
  </ModalCard>;
}
