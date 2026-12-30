import { useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';

/**
 * How tall the page is: the room it has or, under the editor, the one it had before, so going back finds it as it was. Always a
 * number once measured: Android does not go back from one to `flex`, and what later shows above the page would push the tabs away.
 */
export function usePageRoom(covered: boolean) {
  const [room, setRoom] = useState<number>();
  const [kept, setKept] = useState<number>();
  if (!covered && kept !== room) setKept(room);
  return { height: covered ? kept : room, measure: (event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.height) };
}
