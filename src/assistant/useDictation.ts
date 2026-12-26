import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { canDictate, dictation } from './dictation';

const cancel = () => void dictation?.cancelDictation().catch(() => undefined);

/** Dictating a message: the words show up as they are recognized. Leaving the app or the screen ends it, and `keep` gets the ones already heard. */
export function useDictation(keep: (heard: string) => void) {
  const [supported] = useState(canDictate);
  const [recording, setRecording] = useState(false);
  const [heard, setHeard] = useState('');
  const [level, setLevel] = useState(0);
  const listening = useRef(false);
  const words = useRef('');
  const kept = useRef(keep);
  kept.current = keep;
  const alive = useRef(false);
  const sendAfter = useRef(false);
  useEffect(() => {
    alive.current = true;
    const leave = () => {
      if (!listening.current) return;
      cancel();
      if (words.current) kept.current(words.current);
      words.current = '';
    };
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') leave(); });
    return () => {
      alive.current = false;
      subscription.remove();
      leave();
    };
  }, []);
  /** Listens until the user finishes; resolves with what was said, or nothing when canceled. `send`: it should go out right away. */
  const listen = async () => {
    if (!dictation || listening.current) return;
    listening.current = true;
    sendAfter.current = false;
    setRecording(true); setHeard(''); setLevel(0);
    words.current = '';
    const updates = dictation.addListener('onDictation', update => {
      if (!alive.current) return;
      if (update.text !== undefined) { words.current = update.text; setHeard(update.text); }
      if (update.level !== undefined) setLevel(update.level);
    });
    try {
      const said = await dictation.dictate();
      return said && alive.current ? { text: said, send: sendAfter.current } : undefined;
    } finally {
      updates.remove();
      listening.current = false;
      if (alive.current) { setRecording(false); setHeard(''); setLevel(0); }
    }
  };
  const finish = (send: boolean) => {
    sendAfter.current = send;
    void dictation?.finishDictation().catch(() => undefined);
  };
  return { supported, recording, heard, level, listen, finish, cancel };
}
