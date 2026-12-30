import { useSyncExternalStore } from 'react';
import { Alert, View } from 'react-native';
import { Button, Section, Txt } from '../ui';
import { ask } from './ask';
import { openAgain } from './openAgain';
import { accountText, apartChoices, bringQuestion, type LifeParts, onTheWay, someThere, stayedText, stayQuestion, withoutServer } from './parts';
import { keepThisPhone } from './passing';
import { currentPhaseRun, runPhaseAction, watchPhaseRun } from './phaseRun';
import { bringFromServer } from './restore';
import { countUnsent } from './restored';
import { unsentText } from './texts';

/** The step whose data this is about. */
const phase = 5;
const keep = (tell: boolean) => void runPhaseAction(phase, async say => {
  const lost = await keepThisPhone(tell, say);
  Alert.alert('O Life está todo neste celular', stayedText(lost));
});

/** How the phone and the server are with each other: nothing while the server keeps no part of the Life. */
export function BetweenTwo({ address, parts, answers, brief, dismiss }: { address: string; parts: LifeParts; /** The server answered the last time. */ answers: boolean; /** Only what needs the user. */ brief: boolean; dismiss: (id: number) => void }) {
  if (parts.apart) return <Apart address={address} parts={parts} answers={answers} />;
  const { sides, asked, refused, problem } = parts;
  const there = someThere(sides);
  const servers = brief ? parts.servers.filter(account => account.problem) : parts.servers;
  return <>
    {there && (!answers || problem) && <WithoutServer why={answers ? problem : undefined} />}
    {(there && (!brief || asked > 0 || servers.length > 0) || refused.length > 0) && <Section title="Entre o celular e o servidor">
      {refused.map(({ id, text }) => <View key={id} style={{ gap: 8 }}>
        <Txt bold size={14}>Não foi feito no servidor</Txt><Txt size={14}>{text}</Txt>
        <Button title="Entendi" variant="secondary" onPress={() => dismiss(id)} />
      </View>)}
      {there && asked > 0 && <Txt size={14}>{onTheWay(asked, !!problem)}</Txt>}
      {there && servers.map(account => <View key={account.email} style={{ gap: 2 }}><Txt bold size={14}>{account.email}</Txt><Txt muted size={13}>{accountText(account)}</Txt></View>)}
    </Section>}
  </>;
}

function Apart({ address, parts, answers }: { address: string; parts: LifeParts; answers: boolean }) {
  const { busy } = useSyncExternalStore(watchPhaseRun, currentPhaseRun);
  const { bring, advised } = apartChoices(parts);
  const askToBring = async () => {
    const unsent = await countUnsent().catch(() => 0);
    ask(bringQuestion(parts.asked, unsent ? unsentText(unsent) : undefined), () => void runPhaseAction(phase, async say => {
      const left = await bringFromServer(address, say);
      openAgain('Life do servidor neste celular', 'O Life que estava no servidor agora está aqui e vai abrir de novo.', left);
    }));
  };
  return <Section title="Escolha com qual Life continuar">
    <Txt size={14}>Este celular e o servidor têm versões diferentes do Life. Acontece num celular novo ou quando um dos dois volta a uma cópia antiga. Até você escolher, nada passa de um para o outro.</Txt>
    {!bring && <Txt muted size={14}>O servidor não tem nada além do que está aqui.</Txt>}
    {advised === 'bring' && <Txt muted size={14}>Este celular ainda não dividia o Life com o servidor. Se ele é novo, traga o Life do servidor.</Txt>}
    {busy && <Txt bold size={13}>{busy.label}</Txt>}
    {bring && <Button title="Trazer o Life do servidor" variant={advised === 'bring' ? undefined : 'secondary'} busy={!!busy} onPress={() => void askToBring()} />}
    <Button title="Ficar com o que está neste celular" variant={advised === 'stay' ? undefined : 'secondary'} busy={!!busy} onPress={() => ask(stayQuestion, () => keep(answers))} />
  </Section>;
}

/** The way out when the server is not coming back, or when it answers and does not take what this phone tells (`why`). */
export function WithoutServer({ why }: { why?: string }) {
  const { busy } = useSyncExternalStore(watchPhaseRun, currentPhaseRun);
  return <Section title={why ? 'O servidor não está recebendo as mudanças' : 'O servidor não está respondendo'}>
    {!!why && <Txt size={14}>{why}</Txt>}
    <Txt size={14}>O celular continua funcionando, e o que você mudar espera por ele. {why ? 'Se não der para resolver logo' : 'Se ele não for voltar logo'}, dá para trazer tudo de volta agora.</Txt>
    {busy && <Txt bold size={13}>{busy.label}</Txt>}
    <Button title="Trazer tudo de volta sem o servidor" variant="danger" busy={!!busy} onPress={() => ask(withoutServer(!!why), () => keep(!!why))} />
  </Section>;
}
