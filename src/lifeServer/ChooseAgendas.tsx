import { useState, useSyncExternalStore } from 'react';
import { ScrollView } from 'react-native';
import type { Passing } from '../../core/protocol/phaseFormat';
import { Button, ErrorLabel, ModalCard, SettingRow, SettingsGroup, Txt } from '../ui';
import { ask } from './ask';
import { allBackQuestion, backQuestion, describeParts, type LifeParts, type PartRow, passQuestion, someThere } from './parts';
import { bringAllBack, bringBack, passPart } from './passing';
import { currentPhaseRun, runPhaseAction, watchPhaseRun } from './phaseRun';

/** Which agendas the server keeps, one tap for each to go or to come back. `phase`: the step this is of. */
export function ChooseAgendas({ address, phase, parts, passing, close }: { address: string; phase: number; parts: LifeParts; passing?: Passing; close: () => void }) {
  const { busy, problem } = useSyncExternalStore(watchPhaseRun, currentPhaseRun);
  const [tried, setTried] = useState(false);
  const run = (job: Parameters<typeof runPhaseAction>[1]) => { setTried(true); void runPhaseAction(phase, job); };
  const press = (row: PartRow) => row.can === 'pass' ? ask(passQuestion(row, parts), () => run(say => passPart(address, row.part, say)))
    : ask(backQuestion(row, parts), () => run(say => bringBack(row.part, say)));
  return <ModalCard title="Escolher as agendas" icon="cloud-outline" close={close}>
    <Txt muted>{passing?.wait ?? 'Toque para passar ou trazer de volta. Uma por vez, começando pela menos importante.'}</Txt>
    <ScrollView style={{ maxHeight: 400 }}><SettingsGroup>
      {describeParts(parts, passing).map(row => <SettingRow key={row.part} label={row.name} hint={row.hint} value={row.there ? 'No servidor' : 'No celular'}
        onPress={row.can && !busy ? () => press(row) : undefined} />)}
    </SettingsGroup></ScrollView>
    {busy ? <Txt bold size={13}>{busy.label}</Txt> : tried && <ErrorLabel message={problem} />}
    {someThere(parts.sides) && <Button title="Trazer tudo de volta para o celular" variant="secondary" busy={!!busy} onPress={() => ask(allBackQuestion, () => run(bringAllBack))} />}
  </ModalCard>;
}
