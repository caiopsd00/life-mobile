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
/** The keyboard of a computer never covers the page, and its back button is the browser's. */
export const Keyboard = { ...WebKeyboard, dismiss: () => WebKeyboard.dismiss(), metrics: () => undefined, addListener: () => ({ remove: () => undefined }) };
export const BackHandler = { addEventListener: () => ({ remove: () => undefined }), exitApp: () => undefined };
