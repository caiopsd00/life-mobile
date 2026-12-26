import { StyleSheet } from 'react-native';

export const s = StyleSheet.create({
  screen: { flex: 1 }, row: { flexDirection: 'row', alignItems: 'center', gap: 8 }, wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  card: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 13 },
  button: { minHeight: 48, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 13 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 11 },
  field: { borderRadius: 12, borderWidth: 1, minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  scrim: { flex: 1, backgroundColor: '#090d12a8', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  dialog: { width: '100%', maxWidth: 480, maxHeight: '100%', padding: 16, gap: 12, borderWidth: 1,
    borderRadius: 24, elevation: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.24, shadowRadius: 18 },
  dialogIcon: { width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 16, gap: 14, paddingBottom: 32 },
});
