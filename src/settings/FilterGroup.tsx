import { Pressable, View } from 'react-native';
import type { FilterGroup as FilterGroupId } from '../../core/settings/displaySettings';
import { Icon, s, Txt, useTheme } from '../ui';

export const groupNames: Record<FilterGroupId, string> = { mine: 'Minhas agendas', airbnb: 'Agendas Airbnb', contacts: 'Contatos', others: 'Outros' };
export type FilterOption = { id: string; label: string; color?: string; checked: boolean };

/** A group of options, such as agendas: the box marks or clears them all, the rest of the row opens the list. */
export function FilterGroup<Option extends FilterOption>({ title, options, mark, open, toggle }: {
  title: string; options: Option[]; mark: (options: Option[], checked: boolean) => void; open: boolean; toggle: () => void;
}) {
  const t = useTheme();
  const count = options.filter(option => option.checked).length;
  const all = count === options.length;
  return <View>
    <View style={[s.row, { gap: 0 }]}>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={title} accessibilityState={{ checked: all || (count ? 'mixed' : false) }}
        onPress={() => mark(options, !all)}
        style={{ width: 44, minHeight: 48, justifyContent: 'center', paddingLeft: 8 }}>
        <Icon name={all ? 'checkbox' : count ? 'checkbox-outline' : 'square-outline'} size={20} color={count ? t.accent : t.muted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${count} de ${options.length}`} accessibilityState={{ expanded: open }}
        onPress={toggle} android_ripple={{ color: t.tint }} style={[s.row, { flex: 1, minHeight: 48, paddingRight: 8 }]}>
        <View style={s.screen}><Txt bold>{title}</Txt></View>
        <Txt muted size={12}>{count} de {options.length}</Txt>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
      </Pressable>
    </View>
    {open && <View style={{ paddingLeft: 20 }}>{options.map(option => <CheckRow key={option.id} label={option.label} checked={option.checked}
      color={option.color} toggle={() => mark([option], !option.checked)} />)}</View>}
  </View>;
}

export function CheckRow({ label, checked, color, toggle }: { label: string; checked: boolean; color?: string; toggle: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={toggle} style={[s.row, { minHeight: 44, paddingHorizontal: 8 }]}>
    <Icon name={checked ? 'checkbox' : 'square-outline'} size={20} color={color ?? (checked ? t.accent : t.muted)} />
    <View style={s.screen}><Txt lines={2}>{label}</Txt></View>
  </Pressable>;
}
