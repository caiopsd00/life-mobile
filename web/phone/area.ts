import { createContext, useContext } from 'react';
import type { ScaledSize } from 'react-native';

/** The size of the part of the window a screen fills, beside the menu: for the screens, it is the whole window. */
export const Area = createContext<ScaledSize>({ width: 0, height: 0, scale: 1, fontScale: 1 });
export const useArea = () => useContext(Area);
