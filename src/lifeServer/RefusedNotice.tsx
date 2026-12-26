import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { dismissRefused, readWaiting } from '../../core/storage/exchangePhone';
import { Button, ModalCard, Txt } from '../ui';
import { onServerNews } from './exchange';

/** Says, over any screen, which changes of this phone the server did not make: they are already back to how they were. */
export function RefusedNotice() {
  const [refused, setRefused] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    let closed = false;
    const read = () => void readWaiting().then(waiting => { if (!closed) setRefused(waiting.refused); }, () => undefined);
    // One can have come with the Life closed.
    read();
    const stop = onServerNews(read);
    return () => { closed = true; stop(); };
  }, []);
  if (!refused.length) return null;
  const understood = () => { setRefused([]); void dismissRefused(refused.map(({ id }) => id)).catch(() => undefined); };
  return <ModalCard title={refused.length === 1 ? 'Uma mudança não foi feita' : `${refused.length} mudanças não foram feitas`} icon="alert-circle-outline" close={understood} dismissible={false}>
    <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 10 }}>{refused.map(({ id, text }) => <Txt key={id}>{text}</Txt>)}</ScrollView>
    <Button title="Entendi" onPress={understood} />
  </ModalCard>;
}
