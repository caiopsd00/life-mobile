import { DateTime } from 'luxon';
import { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, View } from 'react-native';
import { repeatLabel, ringMoment } from '../core/alarms/alarmLabels';
import { snoozesBySource } from '../core/alarms/alarmList';
import { alarms as phone } from '../src/phone/alarms';
import { DescriptionLinks } from '../src/editor/DescriptionLinks';
import { otherZoneText } from '../src/editor/eventZone';
import { SyncedGoogleDetails } from '../src/editor/GoogleGuests';
import { repeatSummary, seriesRepeat } from '../core/editor/repeatSummary';
import {
  alarmSource, alarmTitle, attendanceFor, type Calendar, type Entry, entryAlerts, eventAlarms, eventStatus, eventStatuses, labels, lastDay, nextAlarmFiring, type Occurrence, occurrenceStatusKey, repeats,
} from '../core/model';
import { recurringOccurrence } from '../core/model/recurringEvents';
import { Icon, type IconName, ModalSurface, s, Txt, useTheme } from '../src/ui';
import { useArea } from './phone/area';
import { loadEntryContext } from './storage';

/** What was clicked: the commitment as the screen had it and which of its days. */
export type Opened = { entry: Entry; day?: string; statusKey?: string };

const capital = (text: string) => text.replace(/^./, letter => letter.toUpperCase());
const longDay = (date: DateTime) => capital(date.setLocale('pt-BR').toFormat(date.year === DateTime.local().year ? "cccc, d 'de' MMMM" : "cccc, d 'de' MMMM 'de' yyyy"));

/** When it happens: "Sexta-feira, 25 de dezembro · 14:00 – 15:00". */
function whenText(entry: Entry, occurrence?: Occurrence) {
  if (entry.allDay) {
    const first = DateTime.fromISO(occurrence?.day ?? entry.startDay);
    const days = Math.round(DateTime.fromISO(entry.endDay).diff(DateTime.fromISO(entry.startDay), 'days').days);
    return days > 0 ? `${longDay(first)} até ${longDay(first.plus({ days })).toLowerCase()}` : `${longDay(first)} · Dia inteiro`;
  }
  const start = (occurrence?.start ?? DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone })).toLocal();
  const end = (occurrence?.end ?? DateTime.fromISO(`${entry.endDay}T${entry.endTime}`, { zone: entry.zone })).toLocal();
  return start.hasSame(end, 'day') ? `${longDay(start)} · ${start.toFormat('HH:mm')} – ${end.toFormat('HH:mm')}` : `${longDay(start)}, ${start.toFormat('HH:mm')} até ${longDay(end).toLowerCase()}, ${end.toFormat('HH:mm')}`;
}

function Line({ icon, text, note, link }: { icon: IconName; text: string; note?: string; link?: string }) {
  const t = useTheme();
  const row = <><Icon name={icon} size={19} color={link ? t.accent : t.muted} />
    <View style={{ flex: 1, gap: 2 }}><Txt color={link ? t.accent : undefined}>{text}</Txt>{!!note && <Txt size={13} muted>{note}</Txt>}</View></>;
  const style = [s.row, { gap: 12, alignItems: 'flex-start' as const, paddingVertical: 5 }];
  return link ? <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(link)} style={style}>{row}</Pressable> : <View style={style}>{row}</View>;
}

const webAddress = (text: string) => /^https?:\/\/\S+$/i.test(text) ? text : undefined;

/** Everything the Life knows of a commitment or an alarm, to read. Changes are made on the phone. */
export function Details({ opened, calendars, revision, close }: { opened: Opened; calendars: Calendar[]; revision: number; close: () => void }) {
  const t = useTheme();
  const area = useArea();
  const [context, setContext] = useState<{ entry?: Entry; parent?: Entry }>({ entry: opened.entry });
  const [read, setRead] = useState(false);
  useEffect(() => {
    let active = true;
    void loadEntryContext(opened.entry.id).then(found => { if (active) { setContext(found); setRead(true); } }, () => undefined);
    return () => { active = false; };
  }, [opened.entry.id, revision]);
  const entry = context.entry ?? opened.entry;
  const gone = read && !context.entry;
  const calendar = calendars.find(({ id }) => id === entry.calendarId);
  const occurrence = useMemo(() => entry.kind === 'alarm' ? undefined : recurringOccurrence(entry, opened.day, opened.statusKey) ?? (opened.day ? recurringOccurrence(entry, opened.day) : undefined), [entry, opened.day, opened.statusKey]);
  const series = context.parent ?? entry;
  const rule = seriesRepeat(series);
  const repetition = entry.kind === 'alarm' ? repeatLabel(entry) : rule ? repeatSummary(rule, series.startDay) : series.icalSeries ? 'Série recorrente da agenda'
    : repeats(series) ? repeatSummary({ ...series, until: lastDay(series) }, series.startDay) : undefined;
  const now = DateTime.local();
  const alerts = entryAlerts(entry, calendar);
  const waits = snoozesBySource(phone?.snoozes() ?? []);
  const rings = alerts.alarm || entry.kind === 'alarm' ? eventAlarms(entry).map(alarm => {
    const on = entry.enabled && alarm.alarmEnabled !== false;
    const at = waits.get(alarmSource(entry, alarm))?.at ?? (on ? nextAlarmFiring(entry, now, alarm)?.at : undefined);
    return { id: alarm.id, title: alarmTitle(entry, alarm) || 'Despertador', note: at !== undefined ? ringMoment(DateTime.fromMillis(at), now) : on ? 'Sem toque previsto' : 'Desligado' };
  }) : [];
  const meeting = entry.meeting.trim();
  const status = eventStatus(entry, occurrence && occurrenceStatusKey(occurrence));
  const place = entry.location.trim();
  const zone = otherZoneText(entry);
  return <ModalSurface close={close}>
    <View style={[s.row, { alignItems: 'flex-start', gap: 12 }]}>
      <View style={{ width: 14, height: 14, borderRadius: 4, marginTop: 7, backgroundColor: entry.color || calendar?.color || t.accent }} />
      <View style={{ flex: 1, gap: 4 }}>
        <Txt size={21} bold header>{entry.title || '(Sem título)'}</Txt>
        <Txt>{entry.kind === 'alarm' ? entry.startTime || eventAlarms(entry)[0].alarmTime : whenText(entry, occurrence)}</Txt>
        {!!zone && <Txt size={13} muted>{zone}</Txt>}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Fechar" onPress={close} style={[s.iconButton, { borderRadius: 22, backgroundColor: t.alt }]}><Icon name="close" size={19} color={t.muted} /></Pressable>
    </View>
    {calendar?.keptByPhone && <Txt muted>Esta agenda ainda é cuidada pelo celular. Mude por lá.</Txt>}
    {gone && <Txt color={t.danger}>Este compromisso foi excluído ou mudou de lugar.</Txt>}
    <ScrollView style={{ maxHeight: Math.max(160, area.height * 0.68) }} contentContainerStyle={{ gap: 4, paddingBottom: 4 }}>
      {!!repetition && <Line icon="repeat-outline" text={repetition} />}
      {entry.kind !== 'alarm' && <Line icon="calendar-outline" text={calendar?.name ?? 'Sem agenda'} note={entry.kind === 'event' ? undefined : labels[entry.kind]} />}
      {entry.kind !== 'alarm' && status !== 'pending' && <Line icon="flag-outline" text={eventStatuses[status]} />}
      {!!meeting && <Line icon="videocam-outline" text={/meet\.google\.com/i.test(meeting) ? 'Abrir o Google Meet' : meeting} link={webAddress(meeting)} />}
      {!!place && <Line icon="location-outline" text={place} link={webAddress(place) ?? (attendanceFor(entry) === 'inPerson' ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}` : undefined)} />}
      {rings.map(({ id, title, note }) => <Line key={id} icon="alarm-outline" text={title === entry.title ? 'Despertador' : title} note={note} />)}
      {!!entry.guests.trim() && !entry.googleDetails && <Line icon="people-outline" text={entry.guests} />}
      {!!entry.description.trim() && <Line icon="document-text-outline" text={entry.description.trim()} />}
      <DescriptionLinks description={entry.description} except={meeting} />
      {!!entry.attachment.trim() && <Line icon="attach-outline" text={entry.attachment} link={webAddress(entry.attachment.trim())} />}
      {entry.googleDetails && <View style={{ gap: 10, paddingTop: 8 }}>
        <SyncedGoogleDetails details={entry.googleDetails} meetLink={meeting} savedContacts={entry.guestContacts?.map(({ email, name }) => ({ email, name }))} /></View>}
    </ScrollView>
  </ModalSurface>;
}
