import { View } from 'react-native-web';

/** A page has no camera cutout or navigation bar over it. */
const none = { top: 0, bottom: 0, left: 0, right: 0 };
export const useSafeAreaInsets = () => none;
export { View as SafeAreaView };
