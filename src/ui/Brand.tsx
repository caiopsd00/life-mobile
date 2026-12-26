import { lifeIcon } from './lifeIcon';
import { Image, View } from 'react-native';
import { Txt, s } from './index';

/** The Life icon beside a title: large on the sign-in screen, compact in the top bar. */
export function Brand({ large = false, title = 'Life' }: { large?: boolean; title?: string }) {
  const size = large ? 54 : 32;
  return <View style={[s.row, { gap: large ? 10 : 9 }]}>
    <Image source={lifeIcon} style={{ width: size, height: size, borderRadius: size * 0.24 }} accessible={false} />
    <View style={{ flexShrink: 1 }}><Txt bold size={large ? 36 : 20} lines={1} header>{title}</Txt></View>
  </View>;
}
