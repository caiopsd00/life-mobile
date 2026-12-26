import { DateTime } from 'luxon';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import type { Calendar, Entry } from '../../core/model';
import { Icon, Txt, s, useTheme } from '../ui';
import { detailRows, whenText } from '../../core/assistant/entryText';

/** A record as it is or as it will be saved; `brief` leaves out what is not needed to recognize it. */
export function EntryDetails({ entry, calendars, brief, newRepeat, titled = true }: {
  entry: Entry; calendars: Calendar[]; brief?: boolean; newRepeat?: boolean; titled?: boolean;
}) {
  const rows = detailRows(entry, calendars, DateTime.local(), { brief, newRepeat });
  return <View style={{ gap: 4 }}>
    {titled && <Txt bold>{entry.title}</Txt>}
    <Txt size={13}>{whenText(entry)}</Txt>
    {rows.map(([label, text], index) => <Txt key={`${label}:${index}`} size={12}><Txt size={12} muted>{label} · </Txt>{text}</Txt>)}
  </View>;
}

/** The same details, open only when asked for. */
export function DetailsToggle(props: Parameters<typeof EntryDetails>[0]) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return <>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${open ? 'Ocultar' : 'Ver'} detalhes de ${props.entry.title}`}
      onPress={() => setOpen(value => !value)} android_ripple={{ color: t.tint }} style={[s.row, { minHeight: 44, gap: 4, alignSelf: 'flex-start', paddingRight: 10 }]}>
      <Txt size={13} bold color={t.accent}>{open ? 'Ocultar detalhes' : 'Ver detalhes'}</Txt>
      <Icon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={t.accent} />
    </Pressable>
    {open && <View style={{ paddingBottom: 8 }}><EntryDetails {...props} titled={false} /></View>}
  </>;
}

export function ProposalAlerts({ alerts }: { alerts: string[] }) {
  const t = useTheme();
  return alerts.map(alert => <View key={alert} style={{ flexDirection: 'row', gap: 5 }}>
    <Icon name="alert-circle-outline" size={15} color={t.danger} />
    <View style={{ flex: 1 }}><Txt size={12} bold>{alert}</Txt></View>
  </View>);
}
