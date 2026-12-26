import { DateTime } from 'luxon';
import { Pressable, View } from 'react-native';
import { AlarmControls } from '../alarms/AlarmSettings';
import { ringIfOn } from '../../core/alarms/alarmEdits';
import { alarmDuration, alarmPauseSummary, offLabel } from '../../core/alarms/alarmLabels';
import { alarmPauseFor, alarmTitle, type Entry, type EventAlarm, nextAlarmTime } from '../../core/model';
import { Button, Card, Icon, s, Txt, useTheme } from '../ui';

/** The alarms of a commitment, one open at a time. */
export function EventAlarmCards({ entry, alarms, saved, now, expanded, expand, change, remove, add }: {
  entry: Entry; alarms: EventAlarm[];
  /** The same alarms as saving leaves them, which is what a closed one says. */
  saved: EventAlarm[]; now: DateTime<true>; expanded: string | null; expand: (id: string | null) => void;
  change: (alarm: EventAlarm) => void; remove: (id: string) => void; add: () => void;
}) {
  const t = useTheme();
  return <>
    {alarms.map((alarm, index) => {
      const open = expanded === alarm.id;
      const shown = saved[index];
      const next = open ? undefined : nextAlarmTime(entry, now, undefined, shown);
      const pause = open || shown.alarmEnabled === false ? undefined : alarmPauseSummary(alarmPauseFor(shown), entry.zone, now);
      return <Card key={alarm.id}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => expand(open ? null : alarm.id)}
          style={[s.between, { minHeight: 44 }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt bold>{alarmTitle(entry, alarm) || `Despertador ${index + 1}`}</Txt>
            {!open && <Txt muted size={13}>{alarmDuration(alarm.alarmOffset ?? 0)} antes · {shown.alarmEnabled === false ? offLabel(ringIfOn(entry, shown, now)?.at, now)
              : next === undefined ? 'Sem disparo previsto' : DateTime.fromMillis(next).toFormat("dd/MM 'às' HH:mm")}</Txt>}
            {pause && pause !== 'Sem pausa' && <Txt muted size={12}>{pause}</Txt>}
          </View>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
        </Pressable>
        {open && <>
          <AlarmControls entry={entry} alarm={alarm} change={change} />
          {alarms.length > 1 && <Button title="Remover despertador" variant="danger" onPress={() => remove(alarm.id)} />}
        </>}
      </Card>;
    })}
    <Button title="Adicionar despertador" icon="add" variant="secondary" onPress={add} />
  </>;
}
