import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { Calendar, CreationDefaults, Entry } from '../../core/model';
import { Button, ErrorLabel, Field, s, Txt, useTheme } from '../ui';
import { panelAddress, samePanel, readPanelAddress } from '../../core/airDomo/address';
import { checkAirDomo, savePanelAddress } from './addressStore';
import { isPanelArea, type PanelArea, panelPage, type PanelSpot, showSpot } from './areas';
import { type AgendaSource, agendaStages } from '../../core/airDomo/panelApi';
import { panelFileRequest } from './panelFileRequest';
import { handlePanelFile, panelFileReply } from './panelFiles';
import { ReservationSync } from './ReservationSync';

const unreachable = 'Não consegui abrir o painel. Confira se o Tailscale está ligado neste celular. O painel fica no servidor.';

/** The Air Domo panel, running on the server and reached through the private network. */
export function AirDomoPanel({ spot, showArea, reload, called, editing, edit, agenda, openAgenda, back, calendars, general, publish, update, remove }: {
  /** What the menu or an alarm asked for. The panel tells when a button of its own goes to another part. */
  spot: PanelSpot; showArea: (area: PanelArea) => void;
  reload: number;
  /** How many times an alarm or a notification of the panel opened it. */
  called: number;
  editing: boolean; edit: (editing: boolean) => void;
  /** A panel result being taken to the agenda, in place of the panel. Its button in the page opens it. */
  agenda: AgendaSource | null; openAgenda: (source: AgendaSource | null) => void;
  /** The phone's back button inside the panel, while it has a window to close or a screen to go back to. */
  back: RefObject<(() => void) | null>;
  calendars: Calendar[]; general: CreationDefaults;
  publish: (entry: Entry) => Promise<void>; update: (entry: Entry, original: Entry) => Promise<() => Promise<void>>; remove: (entry: Entry) => Promise<void>;
}) {
  const t = useTheme();
  const [address, setAddress] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const page = useRef<WebView<object>>(null);
  const goneAt = useRef(0);
  useEffect(() => { void readPanelAddress().then(setAddress); }, []);
  // A reload from the header is also a new try after a failure.
  useEffect(() => { setFailed(false); }, [reload, called]);
  useEffect(() => { page.current?.injectJavaScript(showSpot(spot)); }, [called]);
  // Only opening asks for a page: a part shown by the panel itself does not load it again.
  const source = useMemo(() => ({ uri: address ? panelPage(address, spot) : '' }), [address, reload, attempt, editing, agenda, failed]);
  // A page that left the screen has nothing to go back to.
  useEffect(() => () => { back.current = null; }, [back, reload, attempt, editing, agenda, failed]);

  if (address === undefined) return <ActivityIndicator style={s.screen} color={t.accent} />;
  if (!address || editing) return <AddressForm current={address} cancel={address ? () => edit(false) : undefined}
    save={async next => { await savePanelAddress(next); setAddress(next); setFailed(false); edit(false); }} />;
  if (agenda) return <ReservationSync address={address} source={agenda} calendars={calendars} general={general} publish={publish} update={update} remove={remove} close={() => openAgenda(null)} back={back} />;
  if (failed) return <View style={s.body}>
    <ErrorLabel message={unreachable} />
    <Button title="Tentar de novo" icon="refresh" onPress={() => { setFailed(false); setAttempt(value => value + 1); }} />
    <Button title="Trocar endereço" variant="secondary" onPress={() => edit(true)} />
  </View>;
  return <WebView ref={page} key={`${address}:${reload}:${attempt}`} source={source} style={[s.screen, { backgroundColor: t.background }]}
    startInLoadingState renderLoading={() => <ActivityIndicator style={[StyleSheet.absoluteFill, { backgroundColor: t.background }]} color={t.accent} />}
    setSupportMultipleWindows={false} mixedContentMode="never"
    onShouldStartLoadWithRequest={request => {
      if (samePanel(address, request.url)) return true;
      void Linking.openURL(request.url).catch(() => undefined);
      return false;
    }}
    onMessage={event => {
      // Only the panel's own page opens the agenda, and only says which of its runs to read.
      if (!samePanel(address, event.nativeEvent.url)) return;
      const message = (() => { try { return JSON.parse(event.nativeEvent.data) as Partial<AgendaSource> & { type?: string; inside?: boolean; area?: unknown }; } catch { return null; } })();
      if (message?.type === 'attention') { checkAirDomo(); return; }
      if (message?.type === 'area') { if (isPanelArea(message.area)) showArea(message.area); return; }
      if (message?.type === 'back') { back.current = message.inside ? () => page.current?.injectJavaScript('window.airDomoBack?.();true;') : null; return; }
      // Exporting and importing the agent's file: the page asks, Android's own pickers choose where, no permission needed.
      const file = panelFileRequest(message);
      if (file) { void handlePanelFile(file).then(result => page.current?.injectJavaScript(panelFileReply(file.id, result))); return; }
      if (message?.type === 'agenda' && agendaStages.includes(message.stage!) && Number.isInteger(message.run)) openAgenda({ stage: message.stage!, run: message.run! });
    }}
    // Android may close the page to free memory while the app is behind: it opens again instead of staying blank.
    // Closing again right after, it stops and leaves the try to him.
    onRenderProcessGone={() => {
      const again = Date.now() - goneAt.current < 30_000;
      goneAt.current = Date.now();
      if (again) setFailed(true); else setAttempt(value => value + 1);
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
    <Txt muted>O painel roda no servidor. Para abrir daqui, ligue o Tailscale neste celular com a mesma conta.</Txt>
    <Field label="Endereço do painel" value={text} onChangeText={value => { setText(value); setError(undefined); }} placeholder="https://servidor.exemplo.ts.net"
      autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={submit} />
    <ErrorLabel message={error} />
    <Button title="Abrir painel" onPress={submit} />
    {cancel && <Button title="Cancelar" variant="secondary" onPress={cancel} />}
  </View>;
}
