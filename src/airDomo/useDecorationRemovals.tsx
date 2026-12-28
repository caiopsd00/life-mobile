import { useState } from 'react';
import type { AlarmNotice } from '../../core/alarms/alarmActions';
import { errorMessage } from '../../core/shared/text';
import { useLocalQuery } from '../shared/useLocalQuery';
import * as db from '../../core/storage';
import { Button, ErrorLabel, ModalCard, Txt } from '../ui';
import { shortDay } from '../../core/airDomo/reservations';

/** Asks, one at a time, whether the money of each decoration deleted straight in Google Agenda leaves the revenue. `version` grows with each sync. */
export function useDecorationRemovals({ version, settle, notify }: {
  version: number; settle: (removal: db.DecorationRemoval, counted: boolean) => Promise<(() => Promise<void>) | undefined>; notify: (notice?: AlarmNotice) => void;
}) {
  const [changes, setChanges] = useState(0);
  /** Answered, or left for the next time the Life opens. */
  const [closed, setClosed] = useState<string[]>([]);
  const removals = useLocalQuery('removals', version + changes, db.loadDecorationRemovals);
  const readAgain = () => setChanges(value => value + 1);
  const removal = removals.value?.find(({ eventId }) => !closed.includes(eventId));
  if (!removal) return;
  const close = () => setClosed(ids => [...ids, removal.eventId]);
  const answer = async (counted: boolean) => {
    const undo = await settle(removal, counted);
    // Not closed: undone where it was answered, it is asked here again.
    if (!undo) { readAgain(); notify({ text: 'Você já respondeu no outro aparelho. Nada mudou agora.' }); return; }
    close();
    readAgain();
    const askAgain = () => { setClosed(ids => ids.filter(id => id !== removal.eventId)); readAgain(); };
    notify({ text: counted ? 'O valor continua no faturamento.' : 'O valor saiu do faturamento.',
      undo: () => undo().then(askAgain, () => notify({ text: 'Não consegui falar com o painel. O valor continua fora do faturamento.' })) });
  };
  return <DecorationRemoved key={removal.eventId} removal={removal} answer={answer} later={close} />;
}

function DecorationRemoved({ removal: { title, day }, answer, later }: { removal: db.DecorationRemoval; answer: (counted: boolean) => Promise<void>; later: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const choose = (counted: boolean) => {
    setBusy(true); setError(undefined);
    void answer(counted).catch(problem => { setError(errorMessage(problem, 'Não consegui guardar a resposta.')); setBusy(false); });
  };
  return <ModalCard title="Decoração excluída no Google" icon="gift-outline" dismissible={!busy} close={later}>
    <Txt bold>{`${title}, ${shortDay(day)}`}</Txt>
    <Txt muted>O valor sai do faturamento? Tire se você devolveu o dinheiro. A reserva do hóspede não muda.</Txt>
    <ErrorLabel message={error} />
    <Button title="Tirar do faturamento" variant="danger" busy={busy} onPress={() => choose(false)} />
    <Button title="Manter no faturamento" variant="secondary" disabled={busy} onPress={() => choose(true)} />
    <Button title="Perguntar depois" variant="secondary" disabled={busy} onPress={later} />
  </ModalCard>;
}
