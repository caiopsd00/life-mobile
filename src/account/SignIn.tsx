import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { AppState, Pressable, ScrollView, TextInput, View } from 'react-native';
import { Brand } from '../ui/Brand';
import * as db from '../../core/storage';
import { errorMessage } from '../../core/shared/text';
import { Button, Card, ErrorLabel, Field, Txt, s, useTheme } from '../ui';
import * as auth from './auth';
import { PasswordWorker } from './PasswordWorker';
import type { DerivePassword } from './passwordCrypto';

/** Creates the local account, or unlocks it with the password or the fingerprint. */
export function SignIn({ account, autoBiometric, enter }: {
  account: auth.Account | null; autoBiometric: boolean; enter: (account: auth.Account) => Promise<void>;
}) {
  const t = useTheme(); const [name, setName] = useState(''); const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState(''); const [visible, setVisible] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const passwordWorker = useRef<DerivePassword>(null);
  const emailField = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordField = useRef<ComponentRef<typeof TextInput>>(null);
  const pending = useRef(false);
  const attemptedAutomaticBiometric = useRef(false);
  // Open the local database while the user types, so the agenda is ready sooner.
  useEffect(() => { if (account) void db.prepareDatabase().catch(() => undefined); }, [account]);
  const run = useCallback(async (verify: () => Promise<auth.Account | null>) => {
    if (pending.current) return;
    pending.current = true;
    attemptedAutomaticBiometric.current = true;
    setBusy(true); setError(undefined);
    try {
      const verified = await verify();
      if (verified) await enter(verified);
    } catch (error) {
      setError(errorMessage(error, 'Não foi possível entrar.'));
    } finally {
      pending.current = false; setBusy(false);
    }
  }, [enter]);
  const enterWithDigital = useCallback(() => {
    if (account?.biometric) void run(async () => await auth.unlockBiometric(account) ? account : null);
  }, [account, run]);
  const submit = () => void run(async () => {
    const derive = passwordWorker.current;
    if (!derive) throw new Error('Não foi possível iniciar a verificação da senha. Tente novamente.');
    if (!account) return auth.register(name, email, password, derive);
    if (!await auth.authenticate(account, email, password, derive)) throw new Error('E-mail ou senha incorretos.');
    return account;
  });
  useEffect(() => {
    if (!autoBiometric || !account?.biometric || attemptedAutomaticBiometric.current) return;
    let frame: number | undefined;
    const requestPrompt = () => {
      if (frame !== undefined || attemptedAutomaticBiometric.current) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!attemptedAutomaticBiometric.current && (!AppState.currentState || AppState.currentState === 'active')) enterWithDigital();
      });
    };
    if (!AppState.currentState || AppState.currentState === 'active') requestPrompt();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') requestPrompt(); });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      listener.remove();
    };
  }, [account?.biometric, autoBiometric, enterWithDigital]);
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.body, { flexGrow: 1, justifyContent: 'center', paddingVertical: 24, alignItems: 'stretch' }]}>
    <View style={{ width: '100%', maxWidth: 470, alignSelf: 'center', gap: 17 }}>
      <PasswordWorker ref={passwordWorker} />
      <Brand large /><View style={{ gap: 4 }}><Txt bold size={29}>{account ? 'Bem-vindo de volta' : 'Crie sua conta local'}</Txt><Txt muted>Compromissos, rotinas e despertadores em um só lugar.</Txt></View>
      <Card style={{ borderTopColor: t.accent, borderTopWidth: 3 }}>
        {!account && <Field label="Seu nome" value={name} onChangeText={setName} maxLength={80} autoComplete="name" textContentType="name"
          returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()} />}
        <Field ref={emailField} label="E-mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" maxLength={254}
          autoComplete="email" textContentType="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordField.current?.focus()} />
        <Field ref={passwordField} label="Senha" value={password} onChangeText={setPassword} secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} maxLength={256}
          autoComplete={account ? 'current-password' : 'new-password'} textContentType={account ? 'password' : 'newPassword'} returnKeyType="go" onSubmitEditing={submit} />
        <Pressable accessibilityRole="button" onPress={() => setVisible(v => !v)} hitSlop={12} style={{ alignSelf: 'flex-start' }}>
          <Txt size={13} bold color={t.accent}>{visible ? 'Ocultar senha' : 'Mostrar senha'}</Txt></Pressable>
        <ErrorLabel message={error} />
        <Button title={account ? 'Entrar' : 'Criar conta'} onPress={submit} busy={busy} />
        {busy && <Txt muted size={13}>{account ? 'Verificando seu acesso neste aparelho…' : 'Criando sua conta neste aparelho…'}</Txt>}
        {account?.biometric && <Button title="Entrar com digital" variant="secondary" icon="finger-print" onPress={enterWithDigital} busy={busy} />}
      </Card>
      <Txt size={12} muted>Conta e dados neste aparelho. O e-mail identifica seu perfil; não é enviado. Sem recuperação de senha pela internet.</Txt>
    </View>
  </ScrollView>;
}
