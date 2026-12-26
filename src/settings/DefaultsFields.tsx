import { AlarmSoundField } from '../alarms/AlarmFields';
import { alarmDuration, rampOptions } from '../../core/alarms/alarmLabels';
import { type CreationDefaults, maxAlarmAdvance, maxNotificationAdvance, maxRingMinutes, maxSnooze, type SavedDefaults } from '../../core/model';
import { ChoiceField, DurationField, SettingsGroup, Toggle } from '../ui';

type DefaultsProps = { defaults: CreationDefaults; change: (change: SavedDefaults) => void; title?: string };
/** As many as Google takes in one event. */
const maxDefaultNotifications = 5;
const before = (minutes: number) => minutes ? `${alarmDuration(minutes)} antes` : 'No horário';

function AlarmLead({ defaults: { event }, change }: DefaultsProps) {
  return <DurationField row={{ icon: 'alarm-outline' }} label="Despertador antes do compromisso" value={event.alarmOffset}
    max={maxAlarmAdvance} withDays displayText={before(event.alarmOffset)} change={alarmOffset => change({ event: { alarmOffset } })} />;
}

/** What a new commitment starts with. */
export function EventDefaultsFields({ defaults, change, title, onlyArrivals }: DefaultsProps & {
  /** The agenda only receives what comes from Google, which already has its length. */
  onlyArrivals?: boolean;
}) {
  const { event } = defaults;
  const setOffsets = (offsets: number[]) => change({ event: { offsets: [...new Set(offsets)].sort((a, b) => a - b) } });
  const several = event.offsets.length > 1;
  return <SettingsGroup title={title}>
    {!onlyArrivals && <DurationField row={{ icon: 'time-outline' }} label="Duração" value={event.duration} min={5} max={24 * 60}
      displayText={alarmDuration(event.duration)} change={duration => change({ event: { duration } })} />}
    <Toggle icon="notifications-outline" label="Notificar" value={event.notify} onChange={notify => change({ event: { notify } })} />
    {event.notify && event.offsets.map((offset, index) => <DurationField key={offset} row={{ icon: 'time-outline' }}
      label={several ? `Notificação ${index + 1}` : 'Notificar antes'} value={offset} max={maxNotificationAdvance} withDays displayText={before(offset)}
      change={next => setOffsets(event.offsets.map(item => item === offset ? next : item))}
      clear={several ? () => setOffsets(event.offsets.filter(item => item !== offset)) : undefined} clearLabel="Remover notificação" />)}
    {event.notify && event.offsets.length < maxDefaultNotifications && <DurationField row={{ icon: 'add' }} label="Adicionar notificação" value={30}
      max={maxNotificationAdvance} withDays displayText="" change={offset => setOffsets([...event.offsets, offset])} />}
    <Toggle icon="alarm-outline" label="Tocar como despertador" value={event.wake} onChange={wake => change({ event: { wake } })} />
    {event.wake && <AlarmLead defaults={defaults} change={change} />}
    <Toggle icon="git-commit-outline" label="Mostrar no cronograma" hint="Só os compromissos presenciais aparecem." value={event.timeline}
      onChange={timeline => change({ event: { timeline } })} />
  </SettingsGroup>;
}

/** What a new alarm starts with. */
export function AlarmDefaultsFields({ defaults, change, title, lead }: DefaultsProps & { /** Also how long before a commitment it rings. */ lead?: boolean }) {
  const { alarm } = defaults;
  return <SettingsGroup title={title}>
    <AlarmSoundField row value={alarm.sound} tone={alarm.alarmTone}
      change={(sound, tone) => change({ alarm: { sound: sound === 'gentle' ? 'default' : sound, alarmTone: tone ?? null } })} />
    <Toggle icon="phone-portrait-outline" label="Vibrar" value={alarm.vibrate} onChange={vibrate => change({ alarm: { vibrate } })} />
    <ChoiceField row icon="volume-medium-outline" label="Aumento gradual do volume" value={String(alarm.rampSeconds ?? 0)}
      options={rampOptions} change={seconds => change({ alarm: { rampSeconds: Number(seconds) } })} />
    <DurationField row={{ icon: 'alarm-outline' }} label="Soneca" value={alarm.snooze} min={1} max={maxSnooze}
      displayText={alarmDuration(alarm.snooze)} change={snooze => change({ alarm: { snooze } })} />
    <DurationField row={{ icon: 'hourglass-outline' }} label="Tempo de toque" value={alarm.ringMinutes ?? 5} min={1} max={maxRingMinutes}
      displayText={alarmDuration(alarm.ringMinutes ?? 5)} change={ringMinutes => change({ alarm: { ringMinutes } })} />
    <DurationField row={{ icon: 'notifications-outline' }} label="Aviso antes de tocar" value={alarm.alarmNoticeOffset ?? 120}
      max={maxAlarmAdvance} withDays displayText={alarm.alarmNoticeOffset == null ? 'Sem aviso' : before(alarm.alarmNoticeOffset)}
      change={alarmNoticeOffset => change({ alarm: { alarmNoticeOffset } })}
      clear={alarm.alarmNoticeOffset == null ? undefined : () => change({ alarm: { alarmNoticeOffset: null } })} />
    {lead && <AlarmLead defaults={defaults} change={change} />}
  </SettingsGroup>;
}
