import { reloadAppAsync } from 'expo';
import { Alert } from 'react-native';

/**
 * Another Life took the place of the one the screens still hold: the app opens again. `left`: how many changes it had for Google that
 * did not go. Not a part of any screen: a tap on a notification may have left the one that began it.
 */
export function openAgain(title: string, text: string, left: number) {
  Alert.alert(title, [text,
    ...(left ? [`${left === 1 ? 'Uma mudança esperava' : `${left} mudanças esperavam`} para ir ao Google naquela hora e não ${left === 1 ? 'foi enviada' : 'foram enviadas'}. Confira na Agenda.`] : [])].join('\n\n'),
  [{ text: 'Abrir o Life', onPress: () => void reloadAppAsync() }], { cancelable: false });
}
