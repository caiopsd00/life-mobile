import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';
import { alarmTitle, passedAlarmJob, type Entry, type EventAlarm } from '../../core/model';
import { Button, ErrorLabel, ModalCard, TimeField, Txt, s } from '../ui';
import type { AlarmActions } from '../../core/alarms/alarmActions';
import { alarms } from '../phone/alarms';
import { useDialogJob } from './MoveAlarm';
import { againToday } from '../../core/alarms/move';
import { silentLabel } from '../../core/alarms/quiet';

type PassedAlarm = { entry: Entry; alarm: EventAlarm };

/**
 * "Reativar hoje": alarms whose time already passed today ring once more, at the chosen time. Their own time, repetition
 * and switch stay as they are. `total` counts the selection, to tell about those that did not pass today.
 */
export function RingAgainDialog({ passed, total = passed.length, apply, close }: {
  passed: PassedAlarm[]; total?: number; apply: AlarmActions['ringAgain']; close: () => void;
}) {
  const { busy, error, run } = useDialogJob(close);
  const now = DateTime.local();
  const [time, setTime] = useState(() => againToday(now).toFormat('HH:mm'));
  const at = +DateTime.fromISO(`${now.toFormat('yyyy-MM-dd')}T${time}`);
  const past = at <= +now;
  const silent = past ? undefined : silentLabel(passed.map(of => ({ of, at })), now);
  const others = total - passed.length;
  return <ModalCard title="Reativar hoje" icon="refresh-outline" close={close}>
    <Txt muted>{`${passed.length === 1 ? `${alarmTitle(passed[0].entry, passed[0].alarm)} toca` : `Os ${passed.length} despertadores tocam`} mais uma vez, só hoje.`
      + (others ? ` ${others === 1 ? 'O outro não passou hoje e fica como está' : `Os outros ${others} não passaram hoje e ficam como estão`}.` : '')}</Txt>
    <View style={s.row}><TimeField label="Novo horário" value={time} change={setTime} /></View>
    {past && <Txt muted size={12}>Escolha um horário de hoje que ainda não passou.</Txt>}
    {silent && <Txt muted size={12}>{`${silent[0].toUpperCase()}${silent.slice(1)}: vira só notificação até lá.`}</Txt>}
    <Button title={`Reativar para ${time}`} icon="refresh-outline" busy={busy} disabled={past}
      onPress={() => void run(() => apply(passed, at), 'Não foi possível reativar. O despertador pode estar tocando, ou o novo horário cai em uma pausa.')} />
    <ErrorLabel message={error} />
  </ModalCard>;
}

/** The "Reativar hoje" button of an alarm's own screen, only for one whose time passed today. */
export function RingAgainButton({ entry, alarm, apply }: PassedAlarm & { apply: AlarmActions['ringAgain'] }) {
  const [open, setOpen] = useState(false);
  if (!alarms || !passedAlarmJob(entry, alarm, DateTime.local())) return null;
  return <>
    <Button title="Reativar hoje" icon="refresh-outline" variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: 8 }} />
    {open && <RingAgainDialog passed={[{ entry, alarm }]} apply={apply} close={() => setOpen(false)} />}
  </>;
}
