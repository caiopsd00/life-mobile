import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { useColorScheme } from 'react-native';

// `light` tells components that blend colors over the background which palette is active. `switchThumb` keeps the
// knob of a switch that is on readable over the lime track.
const dark = { light: false, switchThumb: '#f2f2f3', background: '#151719', surface: '#202327', alt: '#2b3036', text: '#f2f2f3', muted: '#aeb6bf', border: '#363d44', primary: '#cae211', onPrimary: '#11120d', accent: '#cae211', tint: '#30371b', danger: '#fb7185', input: '#181b1e' };
const light: typeof dark = { light: true, switchThumb: '#11120d', background: '#f3f5f2', surface: '#ffffff', alt: '#e8ece5', text: '#17181a', muted: '#5c5e62', border: '#d9ded6', primary: '#cae211', onPrimary: '#11120d', accent: '#566308', tint: '#f2f6d4', danger: '#b42318', input: '#ffffff' };
export const useTheme = () => useColorScheme() === 'light' ? light : dark;
export type IconName = ComponentProps<typeof Ionicons>['name'];
export const Icon = ({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) => {
  const t = useTheme(); return <Ionicons name={name} size={size} color={color ?? t.text} />;
};
