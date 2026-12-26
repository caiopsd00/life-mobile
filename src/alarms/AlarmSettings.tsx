import { DateTime } from 'luxon';
import { type ReactNode, useState } from 'react';
import {
  alarmPauseFor, alarmRamp, defaultAlarmNotice, defaultRingMinutes, type Entry, type EventAlarm, maxAlarmAdvance, maxRingMinutes, maxSnooze,
  nextAlarmTime, skippedDays,
} from '../../core/model';
import type { ReviewField } from '../review/review';
import { ChoiceField, DurationField, Icon, SettingRow, SettingsGroup, TimeField, Toggle, useTheme } from '../ui';
import { AlarmGroupField, AlarmPauseField, AlarmSoundField, AlarmTextField } from './AlarmFields';
import { alarmDuration, rampLabel, rampOptions } from '../../core/alarms/alarmLabels';

export function AlarmControls({ entry, alarm, standalone, change, nameRow, fields }: {
  entry: Entry; alarm: EventAlarm; standalone?: boolean; change: (next: EventAlarm, clearSkippedDay?: boolean) => void; nameRow?: ReactNode;
  /** In a review, only these settings show, with nothing folded away. */
  fields?: ReadonlySet<ReviewField>;
}) {
  const t = useTheme();
  const ringMinutes = alarm.ringMinutes ?? defaultRingMinutes;
  const [expanded, setAdvanced] = useState(false);
  const advanced = expanded || !!fields;
  const shows = (...names: ReviewField[]) => !fields || names.some(name => fields.has(name));
  const pause = alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay } : alarm);
  const update = <K extends keyof EventAlarm>(key: K, value: EventAlarm[K]) => change({ ...alarm, [key]: value });
  const ramp = alarmRamp(alarm);
  return <>
    {!standalone && <>
      {shows('title') && <AlarmTextField title={entry.title} value={alarm.text ?? ''} change={v => update('text', v)} />}
      {entry.allDay && shows('schedule') && <TimeField label="Hora do despertador" value={alarm.alarmTime} change={v => update('alarmTime', v)} />}
      {shows('schedule') && <DurationField label="Antecedência" value={alarm.alarmOffset ?? 0} max={maxAlarmAdvance} withDays change={v => update('alarmOffset', v)}
        preview={(minutes, openedAt) => {
          const at = nextAlarmTime(entry, DateTime.fromMillis(openedAt), minutes, alarm);
          return at === undefined ? 'Sem disparo previsto' : `Desperta em ${DateTime.fromMillis(at).toFormat("dd/MM 'às' HH:mm")}`;
        }} />}
    </>}
    {(nameRow || shows('sound', 'vibrate', 'group')) && <SettingsGroup>
      {nameRow}
      {shows('sound') && <AlarmSoundField row value={alarm.sound} tone={alarm.alarmTone} change={(sound, tone) => change({ ...alarm, sound: sound === 'gentle' ? 'default' : sound, alarmTone: tone ?? null })} />}
      {shows('vibrate') && <Toggle icon="phone-portrait-outline" label="Vibrar" value={alarm.vibrate} onChange={v => update('vibrate', v)} />}
      {shows('group') && <AlarmGroupField value={alarm.alarmGroup ?? ''} change={value => update('alarmGroup', value)} />}
    </SettingsGroup>}
    {shows('pause', 'ramp', 'snooze', 'ring', 'notice') && <SettingsGroup>
      {shows('pause') && <AlarmPauseField row value={pause} skipped={skippedDays(standalone ? entry.skipDay : alarm.alarmSkipDay)} zone={entry.zone} change={alarmPause => change({
        ...alarm, alarmPause, alarmEnabled: true, alarmSkipDay: '',
      }, true)} />}
      {!fields && <SettingRow icon="options-outline" label="Controles avançados" hint={advanced ? undefined : `Volume gradual ${rampLabel(ramp).toLowerCase()} · soneca ${alarmDuration(alarm.snooze)}`}
        onPress={() => setAdvanced(value => !value)}
        right={<Icon name={advanced ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />} />}
      {advanced && shows('ramp') && <ChoiceField row icon="volume-medium-outline" label="Aumento gradual do volume" value={String(ramp)}
        hint="Sobe do silêncio até o volume de alarme do celular."
        options={rampOptions.some(option => option.id === String(ramp)) ? rampOptions : [...rampOptions, { id: String(ramp), label: rampLabel(ramp) }]}
        change={seconds => change({ ...alarm, rampSeconds: Number(seconds), sound: alarm.sound === 'gentle' ? 'default' : alarm.sound })} />}
      {advanced && shows('snooze') && <DurationField row={{ icon: 'alarm-outline' }} label="Soneca" value={alarm.snooze} min={1} max={maxSnooze}
        displayText={alarmDuration(alarm.snooze)} change={v => update('snooze', v)} />}
      {advanced && shows('ring') && <DurationField row={{ icon: 'hourglass-outline' }} label="Tempo de toque" value={ringMinutes} min={1} max={maxRingMinutes}
        hint="Ao terminar, entra em soneca sozinho." displayText={alarmDuration(ringMinutes)} change={v => update('ringMinutes', v)} />}
      {advanced && shows('notice') && <DurationField row={{ icon: 'notifications-outline' }} label="Aviso antes de tocar" value={alarm.alarmNoticeOffset ?? defaultAlarmNotice}
        max={maxAlarmAdvance} withDays hint="Notificação para adiar ou dispensar com antecedência."
        displayText={alarm.alarmNoticeOffset == null ? 'Sem aviso' : `${alarmDuration(alarm.alarmNoticeOffset)} antes`} change={v => update('alarmNoticeOffset', v)}
        clear={alarm.alarmNoticeOffset == null ? undefined : () => update('alarmNoticeOffset', null)} />}
    </SettingsGroup>}
  </>;
}
