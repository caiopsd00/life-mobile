import { requireOptionalNativeModule } from 'expo';

export const dictation = requireOptionalNativeModule<{
  supportsDictation(): boolean;
  dictate(): Promise<string | null>;
  finishDictation(): Promise<void>;
  cancelDictation(): Promise<void>;
  addListener(event: 'onDictation', listener: (update: { text?: string; level?: number }) => void): { remove(): void };
}>('LifeDictation');

export function canDictate() {
  try { return dictation?.supportsDictation?.() === true; } catch { return false; }
}
