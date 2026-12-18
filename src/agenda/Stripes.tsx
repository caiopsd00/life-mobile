import { View } from 'react-native';

/** Diagonal stripes over a card, as Google Agenda marks an event answered "Talvez". The card clips them. */
export function Stripes({ color, width, height }: { color: string; width: number; height: number }) {
  const size = Math.ceil(Math.hypot(width, height));
  return <View pointerEvents="none" style={{ position: 'absolute', left: (width - size) / 2, top: (height - size) / 2, width: size, height: size,
    flexDirection: 'row', transform: [{ rotate: '45deg' }] }}>
    {Array.from({ length: Math.ceil(size / 10) }, (_, i) => <View key={i} style={{ width: 5, marginRight: 5, height: '100%', backgroundColor: color }} />)}
  </View>;
}
