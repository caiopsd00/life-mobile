import { requireOptionalNativeModule } from 'expo';

export const dictation = requireOptionalNativeModule<{
  supportsDictation(): boolean;
  dictate(): Promise<string | null>;
  finishDictation(): Promise<void>;
  cancelDictation(): Promise<void>;
}>('LifeChatGPT');

export function canDictate() {
  try { return dictation?.supportsDictation?.() === true; } catch { return false; }
}
