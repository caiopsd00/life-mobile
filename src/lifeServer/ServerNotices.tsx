import { useEffect, useState, useSyncExternalStore } from 'react';
import { readWaiting } from '../../core/storage/exchangePhone';
import { ConfirmDialog } from '../ui';
import { lifeApart, standstill, watchTalks } from './exchange';
import { standstillText } from './parts';
import { RefusedNotice } from './RefusedNotice';

/** What was already said, out of the notice, which goes and comes back with each screen. */
let said: string | undefined;

/** Over any screen, what the user has to know of the server: nothing goes between the two, or it did not make a change. */
export function ServerNotices({ choose }: { /** Opens “Life no servidor”. */ choose: () => void }) {
  const why = useSyncExternalStore(watchTalks, standstill);
  const [text, setText] = useState<string>();
  useEffect(() => {
    let closed = false;
    if (!why) said = undefined;
    setText(undefined);
    if (why && why !== said) void readWaiting().then(({ sides }) => { if (!closed) setText(standstillText(why, { apart: lifeApart(), sides })); }, () => undefined);
    return () => { closed = true; };
  }, [why]);
  if (!text) return <RefusedNotice />;
  const close = () => { said = why; setText(undefined); };
  return <ConfirmDialog title="O celular e o servidor pararam de conversar" description={text} icon="alert-circle-outline" confirmLabel="Abrir “Life no servidor”" cancelLabel="Agora não" close={close} confirm={choose} />;
}
