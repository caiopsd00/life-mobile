import { useRef, useState } from 'react';
import { Keyboard, ScrollView, View } from 'react-native';
import { errorMessage } from '../shared/text';
import { Button, ErrorLabel, Field, ModalCard, Section, SettingRow, SettingsGroup, Txt, s } from '../ui';
import * as auth from './auth';
import { PasswordWorker } from './PasswordWorker';
import type { DerivePassword } from './passwordCrypto';
import { Avatar } from './ProfileAvatar';
import type { ProfilePhoto } from './profilePhoto';

export function Profile({ account, accountChanged, openExit, photo }: {
  account: auth.Account; accountChanged: (a: auth.Account) => void; openExit: () => void; photo?: ProfilePhoto;
}) {
  const [name, setName] = useState(account.name);
  const [error, setError] = useState<string>(); const [feedback, setFeedback] = useState<string>();
  const [checkingPassword, setCheckingPassword] = useState(false); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'profile' | 'link' | 'unlink'>();
  const pending = useRef(false);
  const passwordWorker = useRef<DerivePassword>(null);

  const run = async (action: NonNullable<typeof busy>, job: () => Promise<auth.Account>, success: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setError(undefined); setFeedback(undefined);
    try { accountChanged(await job()); setFeedback(success); }
    catch (error) { setError(errorMessage(error, 'Não foi possível atualizar o perfil.')); }
    finally { pending.current = false; setBusy(undefined); }
  };
  const chooseFingerprint = () => {
    if (pending.current) return;
    setError(undefined); setFeedback(undefined);
    if (!auth.biometricAvailable()) { setError('Cadastre sua digital nas configurações do Android.'); return; }
    setCheckingPassword(true);
  };
  const link = () => {
    if (pending.current) return;
    if (!password) { setError('Informe a senha do Life para vincular sua digital.'); return; }
    const derive = passwordWorker.current;
    if (!derive) { setError('Não foi possível iniciar a verificação da senha. Tente novamente.'); return; }
    Keyboard.dismiss();
    void run('link', async () => {
      setPassword('');
      const next = await auth.linkBiometric(account, password, derive);
      setCheckingPassword(false);
      return next;
    }, 'Na tela de login, toque em Entrar com digital.');
  };
  const cancel = () => {
    if (pending.current) return;
    setPassword(''); setCheckingPassword(false); setError(undefined);
  };
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    <PasswordWorker ref={passwordWorker} />
    <Section title="Meu perfil">
      <View style={[s.row, { gap: 12 }]}>
        <Avatar size={56} photo={photo} />
        <View style={s.screen}><Txt bold size={18}>{account.name}</Txt></View>
      </View>
    </Section>
    <Section title="Seus dados">
      <Field label="Nome" value={name} onChangeText={setName} maxLength={80} /><Txt muted size={13}>{account.email}</Txt>
      <Button title="Salvar perfil" busy={busy === 'profile'} onPress={() => void run('profile', () => auth.renameAccount(account, name), 'Perfil atualizado.')} />
    </Section>
    <Section title="Acesso ao app">
      {checkingPassword ? <>
        <Field label="Senha do Life" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false}
          maxLength={256} editable={!busy} onSubmitEditing={link} />
        <Txt muted size={12}>Confirme sua senha. Em seguida, use o leitor de digital quando o Android pedir.</Txt>
        <Button title="Confirmar e ler digital" icon="finger-print" busy={busy === 'link'} onPress={link} />
        <Button title="Cancelar" variant="secondary" onPress={cancel} />
      </> : <>
        {account.biometric && <Txt>Digital vinculada neste aparelho.</Txt>}
        <Button title={account.biometric ? 'Vincular digital novamente' : 'Vincular minha digital'} variant="secondary" icon="finger-print" onPress={chooseFingerprint} />
        {account.biometric && <Button title="Desativar digital" variant="secondary" busy={busy === 'unlink'}
          onPress={() => void run('unlink', () => auth.unlinkBiometric(account), 'Desbloqueio por digital desativado.')} />}
      </>}
      <Txt muted size={12}>O Android autoriza as biometrias cadastradas no aparelho. Você também pode continuar entrando com sua senha.</Txt>
      <Button title="Sair" variant="secondary" icon="log-out-outline" onPress={() => { if (!pending.current) openExit(); }} />
    </Section>
    <ErrorLabel message={error} />{feedback && <Txt>{feedback}</Txt>}
    <Txt muted size={12}>O Life funciona offline. Desinstalar ou apagar os dados do app remove a agenda local.</Txt>
  </ScrollView>;
}

/** Lock the app or sign out of the account on this device. */
export function ExitDialog({ close, leave }: {
  close: () => void; leave: (status: 'locked' | 'signedOut') => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const changing = useRef(false);
  const cancel = () => { if (!changing.current) close(); };
  const choose = async (status: 'locked' | 'signedOut') => {
    if (changing.current) return;
    changing.current = true;
    setBusy(true); setError(undefined);
    try { await leave(status); }
    catch { setError('Não consegui atualizar o acesso ao Life. Tente novamente.'); }
    finally { changing.current = false; setBusy(false); }
  };
  return <ModalCard title="Bloquear ou sair?" icon="log-out-outline" close={cancel} dismissible={!busy}>
    <SettingsGroup>
      <SettingRow icon="lock-closed-outline" label="Bloquear app" hint="Protege o Life. Use sua digital ou senha para desbloquear."
        onPress={busy ? undefined : () => void choose('locked')} />
      <SettingRow icon="log-out-outline" label="Sair da conta" hint="Encerra a sessão neste aparelho. Seus dados ficam salvos."
        onPress={busy ? undefined : () => void choose('signedOut')} />
    </SettingsGroup>
    <ErrorLabel message={error} />
    <Button title="Cancelar" variant="secondary" onPress={cancel} busy={busy} />
  </ModalCard>;
}
