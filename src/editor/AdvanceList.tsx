import { View } from 'react-native';
import { maxNotificationAdvance } from '../../core/model';
import { DurationField, IconButton, s } from '../ui';

/** How long before the start each reminder goes out: each one changes or leaves, and a new one enters while there is room. */
export function AdvanceList({ values, full, fresh, replace, remove, add, labels }: {
  values: number[]; full: boolean;
  /** The advance a new reminder starts with. */
  fresh: number;
  replace: (old: number, next: number) => void; remove?: (value: number) => void; add: (value: number) => void;
  labels: { item: (position: number) => string; remove: (position: number) => string; add: string; adding: string };
}) {
  return <>
    {values.map((value, index) => <View key={value} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
      <View style={s.screen}><DurationField label={labels.item(index + 1)} value={value} max={maxNotificationAdvance} withDays change={next => replace(value, next)} /></View>
      {remove && <IconButton icon="trash-outline" label={labels.remove(index + 1)} onPress={() => remove(value)} />}
    </View>)}
    {!full && <DurationField label={labels.adding} displayText={labels.add} value={fresh} max={maxNotificationAdvance} withDays change={add} />}
  </>;
}
