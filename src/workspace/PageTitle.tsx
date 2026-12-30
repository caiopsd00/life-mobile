import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Txt } from '../ui';
import { Brand } from '../ui/Brand';

/** What the Life icon takes beside the name, and about how much each letter of it does. */
const icon = 41;
const letter = 11;

/** The page's name in the room its buttons leave. Where it does not fit whole, the `short` one goes, without the Life icon. */
export function PageTitle({ title, short }: { title: string; short?: string }) {
  const { fontScale } = useWindowDimensions();
  const [room, setRoom] = useState<number>();
  const fits = !short || room === undefined || icon + title.length * letter * fontScale <= room;
  return <View style={{ flex: 1 }} onLayout={event => setRoom(event.nativeEvent.layout.width)}>
    {fits ? <Brand title={title} /> : <Txt bold size={20} lines={1} header>{short}</Txt>}
  </View>;
}
