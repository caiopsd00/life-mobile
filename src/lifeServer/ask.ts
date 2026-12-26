import { Alert } from 'react-native';
import type { Question } from './parts';

export const ask = ({ title, text, confirm }: Question, go: () => void) =>
  Alert.alert(title, text, [{ text: 'Cancelar', style: 'cancel' }, { text: confirm, onPress: go }]);
