import type { AppStateEvent, AppStateStatus } from 'react-native';
import { Animated as WebAnimated, AppState as WebAppState, Keyboard as WebKeyboard } from 'react-native-web';
import { useArea } from './area';
import { Modal } from './Modal';
import { FlatList, ScrollView, SectionList } from './ScrollView';
import { Switch } from './Switch';

export * from 'react-native-web';
/** These take the place of the ones above, with what a mouse and a page beside a menu need. */
export { FlatList, Modal, ScrollView, SectionList, Switch, useArea as useWindowDimensions };
export const Animated = { ...WebAnimated, ScrollView: WebAnimated.createAnimatedComponent(ScrollView) };
export const AppState = {
  get currentState() { return WebAppState.currentState; },
  addEventListener(event: AppStateEvent, listener: (state: AppStateStatus) => void) {
    if (event === 'change') return WebAppState.addEventListener(event, listener);
    const told = () => listener(document.hidden ? 'background' : 'active');
    window.addEventListener(event, told);
    return { remove: () => window.removeEventListener(event, told) };
  },
};
/** The keyboard of a computer never covers the page. */
export const Keyboard = { ...WebKeyboard, dismiss: () => WebKeyboard.dismiss(), metrics: () => undefined, addListener: () => ({ remove: () => undefined }) };
/** What the back button closes on the phone, Esc closes here. A dialog has its own way out, and the button of the browser is of the browser. */
export const BackHandler = {
  addEventListener(_event: string, listener: () => boolean | null | undefined) {
    const press = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !document.querySelector('[aria-modal="true"]') && listener()) event.preventDefault();
    };
    addEventListener('keydown', press);
    return { remove: () => removeEventListener('keydown', press) };
  },
  exitApp: () => undefined,
};
