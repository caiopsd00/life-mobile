import { reloadAppAsync } from 'expo';
import { DateTime } from 'luxon';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, ScrollView } from 'react-native';
import { errorMessage } from '../../core/shared/text';
import { canRestore, countUnsent } from './restored';
import { Button, ErrorLabel, LoadState, ModalCard, SettingRow, SettingsGroup, Txt } from '../ui';
import type { KeptCopy } from '../../core/protocol/copyFormat';
import { currentPhaseRun, runPhaseAction, watchPhaseRun } from './phaseRun';
import { restoreCopy } from './restore';
import { listCopies } from './serverApi';

function moment({ at }: KeptCopy) {
  const when = DateTime.fromMillis(at);
  return when.toFormat(when.year === DateTime.local().year ? "dd/MM 'às' HH:mm" : "dd/MM/yyyy 'às' HH:mm");
}
function about({ counts, version, beforeRestore }: KeptCopy) {
  if (!canRestore(version)) return 'De um Life mais novo. Atualize o app para restaurar.';
  const total = (value: number, one: string, many: string) => `${value.toLocaleString('pt-BR')} ${value === 1 ? one : many}`;
  return `${total(counts.entries ?? 0, 'item', 'itens')} em ${total(counts.calendars ?? 0, 'agenda', 'agendas')}${beforeRestore ? ' · Guardada antes de restaurar' : ''}`;
}

/** The copies kept on the server and the way back to one of them. */
export function RestoreCopy({ address, close }: { address: string; close: () => void }) {
  const [copies, setCopies] = useState<KeptCopy[]>();
  const [error, setError] = useState<string>();
  const [chosen, setChosen] = useState<KeptCopy>();
  const [tried, setTried] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const { busy, problem } = useSyncExternalStore(watchPhaseRun, currentPhaseRun);
  const read = useCallback(() => {
    setError(undefined);
    void listCopies(address).then(found => setCopies(found.sort((a, b) => b.at - a.at)), reason => setError(errorMessage(reason, 'Não consegui ler as cópias.')));
  }, [address]);
  useEffect(read, [read]);
  useEffect(() => { void countUnsent().then(setUnsent, () => undefined); }, [chosen]);

  if (!chosen) return <ModalCard title="Restaurar uma cópia" icon="time-outline" close={close}>
    {!copies ? <LoadState error={error} retry={read} /> : <>
      <Txt muted>Escolha para quando o Life volta.</Txt>
      <ScrollView style={{ maxHeight: 360 }}><SettingsGroup>
        {copies.map(copy => <SettingRow key={copy.name} label={moment(copy)} hint={about(copy)}
          onPress={canRestore(copy.version) ? () => { setTried(false); setChosen(copy); } : undefined} />)}
      </SettingsGroup></ScrollView>
    </>}
  </ModalCard>;

  const when = moment(chosen);
  const restore = () => {
    setTried(true);
    void runPhaseAction(1, async say => {
      const left = await restoreCopy(address, chosen, say);
      close();
      // Not a part of this screen: a tap on a notification may have left it meanwhile.
      Alert.alert('Cópia restaurada', [`O Life voltou para ${when} e vai abrir de novo.`,
        ...(left ? [`${left === 1 ? 'Uma mudança esperava' : `${left} mudanças esperavam`} para ir ao Google naquela hora e não ${left === 1 ? 'foi enviada' : 'foram enviadas'}. Confira na Agenda.`] : [])].join('\n\n'),
      [{ text: 'Abrir o Life', onPress: () => void reloadAppAsync() }], { cancelable: false });
    });
  };
  return <ModalCard title={`Voltar para ${when}?`} icon="time-outline" close={close} dismissible={!busy}>
    <Txt>O que você mudou depois de {when} sai do Life. O que está no Google volta na próxima atualização.</Txt>
    <Txt muted>Antes, guardo no servidor uma cópia de como está agora. Ela entra na lista, para você voltar atrás.</Txt>
    {!!unsent && !busy && <Txt muted>{unsent === 1 ? 'Uma mudança de agora ainda não foi ao Google. Tento enviar antes; se não der, ela não vai mais.'
      : `${unsent} mudanças de agora ainda não foram ao Google. Tento enviar antes; se não der, elas não vão mais.`}</Txt>}
    {busy ? <Txt bold size={13}>{busy.label}</Txt> : tried && <ErrorLabel message={problem} />}
    <Button title="Restaurar esta cópia" variant="danger" busy={!!busy} onPress={restore} />
    {!busy && <Button title="Escolher outra" variant="secondary" onPress={() => setChosen(undefined)} />}
  </ModalCard>;
}
