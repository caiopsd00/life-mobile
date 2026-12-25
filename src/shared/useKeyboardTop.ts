import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

/** How far down the screen the keyboard starts, while it is up. */
export function useKeyboardTop() {
  const [top, setTop] = useState(() => Keyboard.metrics()?.screenY);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => setTop(endCoordinates.screenY));
    const hide = Keyboard.addListener('keyboardDidHide', () => setTop(undefined));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return top;
}
