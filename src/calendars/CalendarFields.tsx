import { Pressable, View } from 'react-native';
import { type Calendar, colorNames, colors } from '../../core/model';
import { Chip, ChoiceField, s, Txt, useTheme } from '../ui';

export function Colors({ value, change, inheritLabel }: { value: string; change: (color: string) => void; inheritLabel?: string }) {
  const t = useTheme();
  return <View style={s.wrap}>
    {inheritLabel && <Chip text={inheritLabel} selected={!value} onPress={() => change('')} />}
    {colors.map((c, i) => <Pressable key={c} accessibilityRole="button" accessibilityState={{ selected: c === value }} accessibilityLabel={`Cor ${colorNames[i].toLowerCase()}`}
      onPress={() => change(c)} style={{ width: 38, height: 38, borderRadius: 19, borderWidth: 3, borderColor: c === value ? t.text : t.alt, backgroundColor: c }} />)}
  </View>;
}

export function CalendarPicker({ calendars, selected, allowUnassigned, readOnly, change }: {
  calendars: Calendar[]; selected: string | null; allowUnassigned: boolean; readOnly: boolean; change: (id: string | null) => void;
}) {
  const t = useTheme();
  const calendar = calendars.find(c => c.id === selected);
  const name = calendar?.name ?? (allowUnassigned ? 'Sem agenda' : 'Selecionar agenda');
  const dot = (color: string) => <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: color }} />;
  if (readOnly) return <View style={s.row}>{dot(calendar?.color ?? t.muted)}<Txt>{name}</Txt></View>;
  const options = calendars.map(c => ({ id: c.id, label: c.name, leading: dot(c.color) }));
  if (allowUnassigned) options.push({ id: '', label: 'Sem agenda', leading: dot(t.muted) });
  return <ChoiceField label="Selecionar agenda" value={selected ?? ''} options={options} leading={dot(calendar?.color ?? t.muted)}
    change={id => change(id || null)} />;
}
