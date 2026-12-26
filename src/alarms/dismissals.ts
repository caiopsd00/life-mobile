import { DateTime } from 'luxon';
import { alarmSource, alarmTitle, type Entry, type EventAlarm, eventAlarms } from '../model';

/** A dismissed alarm as Android records it: on the ringing screen, before it rang, or while snoozed. `original`: the ring's own time. */
export type Dismissal = { source: string; at: number; original: number; dismissedAt: number; how: string };
export type DismissedCard = Dismissal & { key: string; title: string; when: string; detail: string; entry?: Entry; alarm?: EventAlarm };
const dismissalHow: Record<string, string> = { ring: 'Desativado tocando', upcoming: 'Dispensado antes de tocar', snooze: 'Soneca desativada', finished: 'Compromisso finalizado' };

/** "07:03", "Ontem, 23:10" or "12/12, 08:00"; inside a sentence, "às 07:03", "ontem às 23:10"… */
function clockLabel(at: DateTime, now: DateTime, inSentence = false) {
  const days = Math.round(now.startOf('day').diff(at.startOf('day'), 'days').days);
  const time = at.toFormat('HH:mm');
  const day = days === 0 ? '' : days === 1 ? 'Ontem' : at.toFormat('dd/MM');
  if (inSentence) return `${day ? `${day.toLowerCase()} ` : ''}às ${time}`;
  return day ? `${day}, ${time}` : time;
}

/** The recently dismissed alarms, newest first, named after the alarm when it still exists. */
export function dismissedCards(entries: Entry[], records: Dismissal[], now: DateTime): DismissedCard[] {
  const bySource = new Map(entries.flatMap(entry => eventAlarms(entry).map(alarm => [alarmSource(entry, alarm), { entry, alarm }] as const)));
  return [...records].sort((a, b) => b.dismissedAt - a.dismissedAt).map(record => {
    const found = bySource.get(record.source);
    const due = DateTime.fromMillis(record.at).setZone(now.zone);
    return {
      ...record, ...found, key: `${record.source}:${record.at}:${record.dismissedAt}`,
      title: found ? alarmTitle(found.entry, found.alarm) : record.source.startsWith('quick:') ? 'Despertador de um evento' : 'Despertador excluído',
      when: clockLabel(DateTime.fromMillis(record.dismissedAt).setZone(now.zone), now),
      detail: `${dismissalHow[record.how] ?? 'Desativado'} · ${record.how === 'upcoming' || record.at > record.dismissedAt ? 'tocaria' : 'tocou'} ${clockLabel(due, now, true)}`,
    };
  });
}
