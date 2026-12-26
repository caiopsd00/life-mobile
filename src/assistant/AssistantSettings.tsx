import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { errorMessage } from '../../core/shared/text';
import { Button, Chip, ConfirmDialog, ErrorLabel, Field, Icon, ModalCard, SettingRow, SettingsGroup, Toggle, Txt, s, useTheme } from '../ui';
import { CostControl } from './AssistantCosts';
import { readAssistantLookups, saveAssistantLookups } from '../../core/assistant/readPreference';
import {
  fetchCredits, fetchKeyInfo, readApiKey, readManagementKey, removeManagementKey, saveApiKey, saveManagementKey, type AccountCredits, type KeyInfo,
} from '../../core/assistant/keys';
import {
  effortLabel, featuredModels, fitEffort, loadCatalog, providerModels, providers, shortModel, type Effort, type ModelOption, type Provider,
} from '../../core/assistant/models';
import { formatCost, formatPrice, formatRate } from '../../core/assistant/prices';
import { onComputer } from '../shared/pointer';
import { type AssistantSettings, type ModelChoice } from '../../core/assistant/settings';

/** Where the user pastes the OpenRouter key. It is checked with OpenRouter before it is kept on the phone. */
export function KeySetup({ profile, saved, intro = true }: { profile: string; saved: () => void; intro?: boolean }) {
  const t = useTheme();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    setBusy(true); setError(undefined);
    try { await saveApiKey(profile, key); setKey(''); saved(); }
    catch (failure) { setError(errorMessage(failure, 'Não consegui salvar a chave.')); }
    finally { setBusy(false); }
  };
  return <View style={{ gap: 12 }}>
    {intro && <View style={{ gap: 6 }}>
      <View style={{ width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
        <Icon name="sparkles" size={26} color={t.accent} /></View>
      <Txt bold size={20} header>Assistente do Life</Txt>
      <Txt muted>Cole a sua chave do OpenRouter para criar, encontrar e ajustar compromissos e despertadores conversando. Você escolhe o modelo e acompanha o custo de cada resposta.</Txt>
    </View>}
    <Field label="Chave do OpenRouter" value={key} onChangeText={setKey} placeholder="sk-or-v1-…" secureTextEntry autoCapitalize="none"
      autoCorrect={false} autoComplete="off" importantForAutofill="no" editable={!busy} onSubmitEditing={() => void save()} />
    <Txt muted size={12}>Crie a chave em openrouter.ai, em Settings → API Keys, com um limite de crédito. {onComputer ? 'Ela fica só no servidor do Life, não volta para esta tela e vai apenas para o OpenRouter. A do celular continua só no celular.' : 'Ela fica só neste aparelho, no armazenamento seguro, e vai apenas para o OpenRouter.'}</Txt>
    <Button title="Salvar chave" icon="key-outline" busy={busy} disabled={!key.trim()} onPress={() => void save()} />
    <ErrorLabel message={error} />
  </View>;
}

/**
 * The optional management key, only for the balance of the whole OpenRouter account. It never answers the chat: OpenRouter
 * refuses chats with it, so the chat key stays as it is.
 */
function ManagementKey({ profile }: { profile: string }) {
  const [saved, setSaved] = useState<boolean>();
  const [credits, setCredits] = useState<AccountCredits>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void readManagementKey(profile).then(stored => {
      setSaved(!!stored);
      if (stored) fetchCredits(stored).then(setCredits, failure => setError(errorMessage(failure, 'Não consegui ler o saldo da conta.')));
    });
  }, [profile]);
  const save = async () => {
    setBusy(true); setError(undefined);
    try { setCredits(await saveManagementKey(profile, key)); setKey(''); setSaved(true); }
    catch (failure) { setError(errorMessage(failure, 'Não consegui salvar a chave de gerenciamento.')); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setError(undefined);
    try { await removeManagementKey(profile); setSaved(false); setCredits(undefined); }
    catch (failure) { setError(errorMessage(failure, 'Não consegui remover a chave de gerenciamento.')); }
  };
  if (saved === undefined) return null;
  return <View style={{ gap: 10 }}>
    {saved ? <>
      <SettingsGroup title="Saldo da conta no OpenRouter">
        <SettingRow icon="wallet-outline" label="Chave de gerenciamento" value={credits ? formatCost(credits.remaining) : undefined}
          hint={credits ? `${formatCost(credits.used)} usados de ${formatCost(credits.purchased)} comprados` : error ?? 'Consultando o saldo da conta…'} />
      </SettingsGroup>
      <Button title="Remover chave de gerenciamento" icon="trash-outline" variant="secondary" onPress={() => void remove()} />
    </> : <>
      <Txt size={13} bold muted header>Saldo da conta no OpenRouter</Txt>
      <Txt muted size={12}>Opcional. Mostra o saldo de créditos da conta inteira no Controle de custos. Essa chave não responde ao chat: a chave acima continua sendo a do Assistente.</Txt>
      <Field label="Chave de gerenciamento" value={key} onChangeText={setKey} placeholder="sk-or-v1-…" secureTextEntry autoCapitalize="none"
        autoCorrect={false} autoComplete="off" importantForAutofill="no" editable={!busy} onSubmitEditing={() => void save()} />
      <Txt muted size={12}>Crie em openrouter.ai, em Settings → Management Keys → Create New Key, de preferência com permissão Read only e uma data de validade. Ela fica só {onComputer ? 'no servidor do Life' : 'neste aparelho'} e vai apenas para o OpenRouter.</Txt>
      <Button title="Salvar chave de gerenciamento" icon="key-outline" busy={busy} disabled={!key.trim()} onPress={() => void save()} />
      <ErrorLabel message={error} />
    </>}
  </View>;
}

const effortName = (effort: Effort | null) => effort ? effortLabel[effort] : 'Padrão do modelo';

/** Model, reasoning level, summary model, zero retention, agenda lookups and the key, in one place. */
export function AssistantSettingsModal({ profile, account, settings, change, close, removeKey }: {
  profile: string; account: string; settings: AssistantSettings; change: (next: AssistantSettings) => void; close: () => void; removeKey: () => Promise<void>;
}) {
  const [picking, setPicking] = useState<'chat' | 'compaction'>();
  const [costs, setCosts] = useState(false);
  const [lookups, setLookups] = useState(true);
  const [info, setInfo] = useState<KeyInfo>();
  const [infoError, setInfoError] = useState<string>();
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();

  const readInfo = () => {
    setInfoError(undefined);
    void readApiKey(profile).then(key => key ? fetchKeyInfo(key) : undefined)
      .then(setInfo, failure => setInfoError(errorMessage(failure, 'Não consegui ler o saldo da chave.')));
  };
  useEffect(() => { void readAssistantLookups(profile).then(setLookups); readInfo(); }, [profile]);

  const spent = info ? [info.usage !== null ? `Gasto: ${formatCost(info.usage)}` : '', info.remaining !== null ? `Restante: ${formatCost(info.remaining)}`
    : info.limit === null ? 'Sem limite de crédito' : ''].filter(Boolean).join(' · ') : undefined;

  return <>
    <ModalCard title="Assistente" icon="settings-outline" close={close} keyboardAware>
      <ScrollView style={{ maxHeight: 520 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14 }}>
        <SettingsGroup title="Modelo">
          <SettingRow icon="sparkles-outline" label="Modelo do chat" value={shortModel(settings.chat.id)}
            hint={`Raciocínio: ${effortName(settings.chat.effort)}`} onPress={() => setPicking('chat')} />
          <SettingRow icon="albums-outline" label="Modelo do resumo" value={shortModel(settings.compaction.id)}
            hint="Resume as mensagens antigas quando a conversa fica longa." onPress={() => setPicking('compaction')} />
        </SettingsGroup>
        <Toggle icon="shield-checkmark-outline" label="Exigir retenção zero (ZDR)" value={settings.zdr}
          hint="Só usa provedores que não guardam suas mensagens. Alguns modelos ficam indisponíveis com isso ligado."
          onChange={zdr => change({ ...settings, zdr })} />
        <Toggle icon="search-outline" label="Permitir que o Assistente consulte minha agenda" value={lookups}
          hint="Ele busca compromissos e despertadores para responder e preparar alterações. Alterar continua exigindo sua aprovação."
          onChange={value => { setLookups(value); void saveAssistantLookups(profile, value).catch(() => setError('Não consegui salvar a preferência.')); }} />
        <SettingsGroup title="Chave do OpenRouter">
          <SettingRow icon="key-outline" label={info?.label || (onComputer ? 'Chave salva no servidor do Life' : 'Chave salva neste aparelho')} hint={spent ?? infoError ?? 'Consultando o saldo…'} />
          <SettingRow icon="wallet-outline" label="Controle de custos" hint="O gasto registrado no Life ao lado do que o OpenRouter informa."
            onPress={() => setCosts(true)} />
        </SettingsGroup>
        <ManagementKey profile={profile} />
        {infoError && <Button title="Consultar o saldo de novo" variant="secondary" icon="refresh-outline" onPress={readInfo} />}
        {replacing ? <KeySetup profile={profile} intro={false} saved={() => { setReplacing(false); readInfo(); }} />
          : <Button title="Trocar chave" icon="swap-horizontal-outline" variant="secondary" onPress={() => setReplacing(true)} />}
        <Button title="Remover chave" icon="trash-outline" variant="danger" onPress={() => setRemoving(true)} />
        <ErrorLabel message={error} />
      </ScrollView>
    </ModalCard>
    {picking && <ModelPicker title={picking === 'chat' ? 'Modelo do chat' : 'Modelo do resumo'} value={settings[picking]}
      close={() => setPicking(undefined)} choose={choice => { change({ ...settings, [picking]: choice }); setPicking(undefined); }} />}
    {costs && <CostControl scope={{ profile, account }} close={() => setCosts(false)} />}
    {removing && <ConfirmDialog title="Remover a chave?" icon="key-outline" danger confirmLabel="Remover"
      description={`A chave sai ${onComputer ? 'do servidor do Life e o Assistente para no computador' : 'deste aparelho e o Assistente para'} até você colar outra. A conversa e o histórico continuam. A chave continua válida no OpenRouter até você revogá-la lá.`}
      close={() => setRemoving(false)} confirm={() => void removeKey().catch(failure => setError(errorMessage(failure, 'Não consegui remover a chave.')))} />}
  </>;
}

/** Suggested models first; the search covers every model that can use the Life tools. */
function ModelPicker({ title, value, choose, close }: {
  title: string; value: ModelChoice; choose: (choice: ModelChoice) => void; close: () => void;
}) {
  const t = useTheme();
  const [models, setModels] = useState<ModelOption[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(value.id);
  const [effort, setEffort] = useState<Effort | null>(value.effort);
  const [tab, setTab] = useState<Provider | 'featured'>('featured');

  const load = (refresh = false) => {
    setError(undefined);
    loadCatalog(refresh).then(setModels, failure => setError(errorMessage(failure, 'Não consegui baixar a lista de modelos.')));
  };
  useEffect(() => load(), []);

  const shown = useMemo(() => {
    if (!models) return [];
    const words = query.trim().toLowerCase();
    if (words) return models.filter(model => `${model.name} ${model.id}`.toLowerCase().includes(words));
    if (tab !== 'featured') return providerModels(models, tab);
    const featured = featuredModels.flatMap(id => models.filter(model => model.id === id));
    const current = models.find(model => model.id === value.id);
    return current && !featured.includes(current) ? [current, ...featured] : featured;
  }, [models, query, value.id, tab]);
  const model = models?.find(item => item.id === selected);
  const pick = (next: ModelOption) => { setSelected(next.id); setEffort(fitEffort(next, effort)); };

  return <ModalCard title={title} icon="sparkles-outline" close={close} keyboardAware>
    <Field label="Buscar modelo" value={query} onChangeText={setQuery} placeholder="Nome ou provedor, como claude ou gemini"
      autoCapitalize="none" autoCorrect={false} />
    {!models ? error ? <><ErrorLabel message={error} /><Button title="Tentar novamente" variant="secondary" onPress={() => load(true)} /></>
      : <Txt muted>Carregando os modelos…</Txt> :
      <>{!query.trim() && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 6 }} style={{ flexGrow: 0 }}>
        {[{ id: 'featured' as const, label: 'Sugeridos' }, ...providers].map(item =>
          <Chip key={item.id} text={item.label} selected={tab === item.id} onPress={() => setTab(item.id)} />)}
      </ScrollView>}
      <ScrollView style={{ maxHeight: 300 }} keyboardShouldPersistTaps="handled">
        {!query.trim() && tab !== 'featured' && <Txt size={12} muted>Todos os modelos da {providers.find(item => item.id === tab)?.label} com ferramentas, do mais novo ao mais antigo.</Txt>}
        {!!shown.length && <View style={[s.row, { gap: 12, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 4 }]}>
          <View style={{ flex: 1 }}><Txt size={12} bold muted>{!query.trim() && tab === 'featured' ? 'Sugeridos' : 'Modelo'}</Txt></View>
          <View style={{ alignItems: 'flex-end' }}>
            <Txt size={12} bold muted>Entrada / Saída</Txt>
            <Txt size={11} muted>US$ por 1 milhão de tokens</Txt>
          </View>
        </View>}
        {shown.map(item => <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ checked: item.id === selected }}
          accessibilityLabel={`${item.name}. ${formatPrice(item)}`} onPress={() => pick(item)}
          style={[s.row, { minHeight: 56, gap: 12, paddingHorizontal: 8, paddingVertical: 8, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
          <Icon name={item.id === selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={item.id === selected ? t.accent : t.muted} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt bold lines={2}>{tab !== 'featured' && !query.trim() ? item.name.replace(/^[^:]+:\s*/, '') : item.name}</Txt>
            {(!!item.efforts.length || item.images) && <Txt muted size={12}>{[item.efforts.length ? 'Com raciocínio' : '', item.images ? 'Lê fotos' : ''].filter(Boolean).join(' · ')}</Txt>}
          </View>
          <View style={{ flexShrink: 0, alignItems: 'flex-end' }}><Txt bold size={13}>{formatRate(item)}</Txt></View>
        </Pressable>)}
        {!shown.length && <Txt muted>{query.trim() ? `Nenhum modelo com ferramentas encontrado para “${query.trim()}”.` : 'Nenhum modelo com ferramentas nesta lista agora.'}</Txt>}
      </ScrollView></>}
    {model && <View style={{ gap: 8 }}>
      <Txt size={13} bold>Raciocínio</Txt>
      {model.efforts.length ? <View style={[s.wrap, { gap: 6 }]}>
        {model.efforts.map(level => <Chip key={level} text={effortLabel[level]} selected={effort === level} onPress={() => setEffort(level)} />)}
      </View> : <Txt muted size={12}>Este modelo não tem níveis de raciocínio.</Txt>}
      {!model.images && <Txt muted size={12}>Este modelo não lê fotos: mensagens com fotos vão falhar com ele.</Txt>}
    </View>}
    <Button title="Usar este modelo" icon="checkmark" disabled={!model}
      onPress={() => model && choose({ id: model.id, effort: fitEffort(model, effort) })} />
  </ModalCard>;
}
