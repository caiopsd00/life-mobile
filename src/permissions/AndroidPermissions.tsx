import { isRunningInExpoGo } from 'expo';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Linking, PermissionsAndroid, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { alarms } from '../../core/alarms/alarms';
import { canDictate } from '../assistant/dictation';
import { Button, Card, ErrorLabel, Icon, Txt, s, useTheme } from '../ui';
import { isPermissionPending, nextPermission, permissionAfterGrant, permissionSteps, type PermissionKey, type SetupStatus } from './permissionFlow';

const requiresSetup = Platform.OS === 'android' && !isRunningInExpoGo();
type Attempt = { key: PermissionKey; phase: 'prompt' | 'settings' | 'checking'; departed: boolean };

export function AndroidPermissions({ children }: { children: ReactNode }) {
  return requiresSetup ? <PermissionGate>{children}</PermissionGate> : children;
}

function PermissionGate({ children }: { children: ReactNode }) {
  const t = useTheme();
  const [status, setStatus] = useState<SetupStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [foreground, setForeground] = useState(() => AppState.currentState !== 'background');
  const [automatic, setAutomatic] = useState<PermissionKey>();
  const [opened, setOpened] = useState(false);
  // The confirmation screen only appears after something was granted in this session.
  const sawPending = useRef(false);
  // After the app was shown, keep it mounted under the checklist so nothing typed is lost.
  const [entered, setEntered] = useState(false);
  const attempt = useRef<Attempt | undefined>(undefined);
  const reading = useRef<Promise<SetupStatus | undefined> | undefined>(undefined);

  const verify = useCallback(() => {
    if (reading.current) return reading.current;
    const check = (async () => {
      if (!alarms) throw new Error('Este APK está sem o módulo nativo de despertadores. Atualize o Life.');
      const microphone = canDictate() ? await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) : null;
      return { ...alarms.status(), microphone };
    })().then(result => {
      setStatus(result);
      setError(undefined);
      return result;
    }, error => {
      setStatus(undefined);
      setError(alarms ? 'Não consegui verificar as permissões do Android.' : error.message);
      return undefined;
    }).finally(() => { reading.current = undefined; });
    reading.current = check;
    return check;
  }, []);

  const finishAttempt = useCallback(async (current: Attempt) => {
    if (attempt.current !== current || current.phase === 'checking') return;
    current.phase = 'checking';
    const result = await verify();
    attempt.current = undefined;
    setBusy(false);
    if (result) setAutomatic(permissionAfterGrant(result, current.key));
  }, [verify]);

  useEffect(() => {
    void verify();
    const returned = () => {
      setForeground(true);
      const pending = attempt.current;
      if (!pending) void verify();
      else if (pending.phase === 'settings' && pending.departed) void finishAttempt(pending);
    };
    const left = () => {
      setForeground(false);
      const pending = attempt.current;
      if (pending?.phase === 'settings') pending.departed = true;
    };
    const change = AppState.addEventListener('change', state => { if (state === 'active') returned(); else left(); });
    const focus = AppState.addEventListener('focus', returned);
    const blur = AppState.addEventListener('blur', left);
    return () => { change.remove(); focus.remove(); blur.remove(); };
  }, [verify, finishAttempt]);

  const request = useCallback(async (key: PermissionKey) => {
    const native = alarms;
    if (!native || attempt.current) return;
    const current: Attempt = { key, phase: 'prompt', departed: false };
    attempt.current = current;
    setBusy(true);
    setError(undefined);
    const settings = async (launch: () => Promise<boolean | void>) => {
      current.phase = 'settings';
      if (await launch() === false) await finishAttempt(current);
    };
    try {
      switch (key) {
        case 'notifications': {
          const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
          if (Number(Platform.Version) >= 33 && !await PermissionsAndroid.check(permission)) {
            const result = await PermissionsAndroid.request(permission);
            if (result !== PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
              await finishAttempt(current);
              break;
            }
          }
          await settings(() => native.requestNotifications());
          break;
        }
        case 'microphone': {
          const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
          if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) await settings(() => Linking.openSettings());
          else await finishAttempt(current);
          break;
        }
        case 'exact': await settings(() => native.requestExact()); break;
        case 'fullScreen': await settings(() => native.requestFullScreen()); break;
        case 'overlay': await settings(() => native.requestOverlay()); break;
        case 'alarmHeadsUp': await settings(() => native.openChannelSettings('alarm')); break;
        case 'reminderChannel': await settings(() => native.openChannelSettings('notification')); break;
        case 'backgroundAllowed': await settings(() => Linking.openSettings()); break;
      }
    } catch {
      if (attempt.current !== current) return;
      attempt.current = undefined;
      setBusy(false);
      setError('Não consegui abrir essa configuração. Tente novamente.');
    }
  }, [finishAttempt]);

  const next = status && nextPermission(status);
  const complete = !!status && !next && !busy;
  if (next) sawPending.current = true;
  const ready = complete && (opened || entered || !sawPending.current);
  useEffect(() => {
    if (!ready) return;
    setEntered(true);
    // Installing the APK erased the notifications, and now the app may show them again.
    void alarms?.restoreEventNoticesOnce().catch(() => undefined);
  }, [ready]);

  useEffect(() => {
    if (!automatic || !foreground || busy) return;
    setAutomatic(undefined);
    if (automatic === next?.key) void request(automatic);
  }, [automatic, foreground, busy, next?.key, request]);

  useEffect(() => {
    if (!complete) {
      setOpened(false);
      return;
    }
    if (!foreground || opened) return;
    const timer = setTimeout(() => setOpened(true), 1000);
    return () => clearTimeout(timer);
  }, [complete, foreground, opened]);

  // Nothing to show until the first check finishes; it takes a moment.
  if (!ready && !status && !error && !entered) return <View style={[s.screen, { backgroundColor: t.background }]} />;
  if (!ready && complete && !entered) return <View style={[s.screen, { justifyContent: 'center', alignItems: 'center', gap: 16, padding: 24 }]}
    accessibilityLiveRegion="polite">
    <Icon name="checkmark-circle" color={t.accent} size={72} />
    <Txt bold size={25}>Tudo liberado</Txt>
    <Txt muted>Entrando no Life…</Txt>
  </View>;

  const remaining = status && permissionSteps.filter(step => isPermissionPending(status, step.key)).length;
  const total = permissionSteps.length - (status?.microphone === null ? 1 : 0);
  const checkNow = () => {
    const pending = attempt.current;
    if (pending?.phase === 'settings') void finishAttempt(pending);
    else if (!pending) void verify();
  };

  const checklist = <View style={[s.screen, { backgroundColor: t.background }]}>
    <ScrollView contentContainerStyle={s.body}>
      <View style={{ gap: 6 }}>
        <Txt bold size={27}>Permissões do Life</Txt>
        <View accessibilityLiveRegion="polite">
          <Txt muted>{remaining === undefined ? 'Conferindo as permissões do Android' : `${total - remaining} de ${total} liberadas · ${remaining} pendente${remaining === 1 ? '' : 's'}`}</Txt>
        </View>
      </View>
      <Card style={{ gap: 0, paddingVertical: 4 }}>
        {permissionSteps.map((step, index) => {
          const value = status?.[step.key];
          const label = value === null ? 'Não se aplica' : value ? 'Liberada' : value === false ? 'Pendente' : 'A verificar';
          return <View key={step.key} style={{ paddingVertical: 11, gap: 4, borderColor: t.border,
            borderBottomWidth: index < permissionSteps.length - 1 ? 1 : 0 }}>
            <View style={s.between}>
              <View style={[s.row, { flex: 1, gap: 7 }]}>
                <Icon name={value === true ? 'checkmark-circle' : 'ellipse-outline'} color={value ? t.accent : t.muted} size={17} />
                <View style={s.screen}><Txt bold size={14}>{step.title}</Txt></View>
              </View>
              <Txt size={12} color={value === true || step === next ? t.accent : t.muted}>{label}</Txt>
            </View>
            {step === next && <View style={{ marginLeft: 24 }}><Txt muted size={12}>{step.detail}</Txt></View>}
          </View>;
        })}
      </Card>
      <ErrorLabel message={error} />
      {!status && !error && <ActivityIndicator color={t.accent} />}
    </ScrollView>
    {(next || error) && <View style={{ gap: 8, padding: 16, backgroundColor: t.surface, borderTopWidth: 1, borderColor: t.border }}>
      {next && <Button title={next.action} onPress={() => void request(next.key)} busy={busy} />}
      <Button title="Verificar permissões" variant="secondary" onPress={checkNow} />
    </View>}
  </View>;
  if (!ready && !entered) return checklist;
  // One tree shape once the app is shown, so a later check never remounts it.
  return <View style={s.screen}>{children}{!ready && <View style={StyleSheet.absoluteFill}>{checklist}</View>}</View>;
}
