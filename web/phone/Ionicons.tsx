import glyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json';

/** The same icons of the phone, from the same font. */
export default function Ionicons({ name, size, color }: { name: keyof typeof glyphs; size: number; color?: string }) {
  return <span aria-hidden style={{ fontFamily: 'Ionicons', fontSize: size, lineHeight: 1, color, userSelect: 'none', flexShrink: 0 }}>{String.fromCodePoint(glyphs[name])}</span>;
}
