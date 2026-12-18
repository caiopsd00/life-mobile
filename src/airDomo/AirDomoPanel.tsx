import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { Calendar, CreationDefaults, Entry } from '../model';
import { Button, ErrorLabel, Field, s, Txt, useTheme } from '../ui';
import { panelAddress, samePanel } from './address';
import { readPanelAddress, savePanelAddress } from './addressStore';
import { ReservationSync } from './ReservationSync';

const unreachable = 'Não consegui abrir o painel. Confira se o Tailscale está ligado neste celular e se o Mac está ligado, no carregador, com o painel aberto.';

/** The Air Domo panel, running on the Mac and reached through the private network. */
export function AirDomoPanel({ reload, editing, edit, syncing, sync, calendars, general, revision, publish }: {
  reload: number; editing: boolean; edit: (editing: boolean) => void;
  /** "Sincronizar reservas" in place of the panel. */
  syncing: boolean; sync: (syncing: boolean) => void;
  calendars: Calendar[]; general: CreationDefaults; revision: number; publish: (entry: Entry) => Promise<void>;
}) {
  const t = useTheme();
  const [address, setAddress] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { void readPanelAddress().then(setAddress); }, []);
  // A reload from the header is also a new try after a failure.
  useEffect(() => { setFailed(false); }, [reload]);

  if (address === undefined) return <ActivityIndicator style={s.screen} color={t.accent} />;
  if (!address || editing) return <AddressForm current={address} cancel={address ? () => edit(false) : undefined}
    save={async next => { await savePanelAddress(next); setAddress(next); setFailed(false); edit(false); }} />;
  if (syncing) return <ReservationSync address={address} calendars={calendars} general={general} revision={revision} publish={publish} close={() => sync(false)} />;
  if (failed) return <View style={s.body}>
    <ErrorLabel message={unreachable} />
    <Button title="Tentar de novo" icon="refresh" onPress={() => { setFailed(false); setAttempt(value => value + 1); }} />
    <Button title="Trocar endereço" variant="secondary" onPress={() => edit(true)} />
  </View>;
  return <WebView key={`${address}:${reload}:${attempt}`} source={{ uri: address }} style={[s.screen, { backgroundColor: t.background }]}
    startInLoadingState renderLoading={() => <ActivityIndicator style={[StyleSheet.absoluteFill, { backgroundColor: t.background }]} color={t.accent} />}
    setSupportMultipleWindows={false} mixedContentMode="never"
    onShouldStartLoadWithRequest={request => {
      if (samePanel(address, request.url)) return true;
      void Linking.openURL(request.url).catch(() => undefined);
      return false;
    }}
    onError={() => setFailed(true)} onHttpError={event => { if (event.nativeEvent.statusCode >= 500) setFailed(true); }} />;
}

function AddressForm({ current, save, cancel }: { current: string; save: (address: string) => Promise<void>; cancel?: () => void }) {
  const [text, setText] = useState(current);
  const [error, setError] = useState<string>();
  const submit = () => {
    const address = panelAddress(text);
    if (!address) { setError('Use o endereço https do painel, como aparece no Tailscale.'); return; }
    void save(address).catch(() => setError('Não consegui salvar o endereço neste aparelho.'));
  };
  return <View style={s.body}>
    <Txt muted>O painel roda no Mac. Para abrir daqui, ligue o Tailscale neste celular com a mesma conta do Mac.</Txt>
    <Field label="Endereço do painel" value={text} onChangeText={value => { setText(value); setError(undefined); }} placeholder="https://macbook-domo.exemplo.ts.net"
      autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={submit} />
    <ErrorLabel message={error} />
    <Button title="Abrir painel" onPress={submit} />
    {cancel && <Button title="Cancelar" variant="secondary" onPress={cancel} />}
  </View>;
}
