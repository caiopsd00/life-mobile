import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { assistantCostRecord } from '../../core/storage';
import { errorMessage } from '../../core/shared/text';
import { Button, ConfirmDialog, ErrorLabel, Field, ModalCard, Txt, s, useTheme } from '../ui';
import { costByModel, costTotals, type CostPeriod, type CostRecord } from '../../core/assistant/costs';
import {
  limitNames, limitStatuses, parseLimit, readLimits, renewLabel, saveLimits, type LimitKind, type LimitStatus, type UsageLimits,
} from '../../core/assistant/limits';
import { onComputer } from '../shared/pointer';
import type { ChatScope } from '../../core/assistant/history';
import { fetchCredits, fetchKeyInfo, readApiKey, readManagementKey, type AccountCredits, type KeyInfo } from '../../core/assistant/keys';
import { shortModel } from '../../core/assistant/models';
import { formatCost } from '../../core/assistant/prices';

const periods: { key: CostPeriod; label: string; openRouter: keyof Pick<KeyInfo, 'daily' | 'weekly' | 'monthly' | 'usage'> }[] = [
  { key: 'day', label: 'Hoje', openRouter: 'daily' }, { key: 'week', label: 'Esta semana', openRouter: 'weekly' },
  { key: 'month', label: 'Este mês', openRouter: 'monthly' }, { key: 'all', label: 'Total', openRouter: 'usage' },
];
/** One usage limit: how much of it the current window used, when it renews, and the ways to change or reset it. */
function LimitCard({ status, now, editing, edit, save, reset }: {
  status: LimitStatus; now: number; editing: boolean; edit: (open: boolean) => void; save: (usd: number) => void; reset: () => void;
}) {
  const t = useTheme();
  const [text, setText] = useState('');
  useEffect(() => { if (editing) setText(status.usd ? status.usd.toFixed(2).replace('.', ',') : '0'); }, [editing, status.usd]);
  const typed = parseLimit(text);
  const share = status.usd > 0 ? Math.min(1, status.spent / status.usd) : 0;
  const color = status.reached ? t.danger : t.accent;
  const renews = status.endsAt === null ? 'Começa na próxima mensagem' : `Renova ${renewLabel(status.endsAt, now)}`;
  return <View accessible={!editing} accessibilityLabel={`${limitNames[status.kind]}: ${formatCost(status.spent)} de ${status.usd ? formatCost(status.usd) : 'sem limite'}. ${status.usd ? renews : ''}`}
    style={{ gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: status.reached ? t.danger : t.border, backgroundColor: t.surface }}>
    <View style={s.between}>
      <Txt bold>{limitNames[status.kind]}</Txt>
      <Txt bold color={status.reached ? t.danger : undefined}>{status.usd ? `${formatCost(status.spent)} de ${formatCost(status.usd)}` : 'Sem limite'}</Txt>
    </View>
    {status.usd > 0 && <View style={{ height: 8, borderRadius: 4, backgroundColor: t.alt, overflow: 'hidden' }}>
      <View style={{ width: `${share * 100}%`, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>}
    <Txt muted size={12}>{status.reached ? `Limite atingido: o Assistente volta a enviar ${status.endsAt === null ? 'na próxima janela' : renewLabel(status.endsAt, now)}.` : renews}</Txt>
    {editing ? <View style={{ gap: 8 }}>
      <Field label="Limite em US$ (0 para sem limite)" value={text} onChangeText={setText} keyboardType="decimal-pad" autoFocus
        onSubmitEditing={() => typed !== undefined && save(typed)} />
      <View style={[s.row, { gap: 8 }]}>
        <View style={{ flex: 1 }}><Button title="Cancelar" variant="secondary" onPress={() => edit(false)} /></View>
        <View style={{ flex: 1 }}><Button title="Salvar" disabled={typed === undefined} onPress={() => typed !== undefined && save(typed)} /></View>
      </View>
    </View> : <View style={[s.row, { gap: 8 }]}>
      <View style={{ flex: 1 }}><Button title="Editar" icon="create-outline" variant="secondary" onPress={() => edit(true)} /></View>
      <View style={{ flex: 1 }}><Button title="Zerar" icon="refresh-outline" variant="secondary" disabled={!status.spent && status.endsAt === null} onPress={reset} /></View>
    </View>}
  </View>;
}

const resets: Record<string, string> = { daily: 'renova todo dia', weekly: 'renova toda semana', monthly: 'renova todo mês' };

/**
 * The cost control: the Life's own record of every answer, side by side with what OpenRouter says the key spent and has
 * left. Both read the same UTC periods, so a gap means spending outside this phone or answers without a price.
 */
export function CostControl({ scope, close }: { scope: ChatScope; close: () => void }) {
  const t = useTheme();
  const [record, setRecord] = useState<CostRecord[]>();
  const [info, setInfo] = useState<KeyInfo | null>();
  // The balance of the whole account, only with the optional management key; null when there is none.
  const [credits, setCredits] = useState<AccountCredits | null>();
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const [loading, setLoading] = useState(false);
  const [limits, setLimits] = useState<UsageLimits>();
  const [editing, setEditing] = useState<LimitKind>();
  const [resetting, setResetting] = useState<LimitKind>();
  useEffect(() => { void readLimits(scope.profile).then(setLimits, () => setError('Não consegui ler os limites de uso.')); }, [scope.profile]);
  const changeLimits = (next: UsageLimits) => {
    setLimits(next);
    void saveLimits(scope.profile, next, limits).catch(() => setError('Não consegui salvar os limites de uso.'));
  };
  const load = () => {
    setLoading(true); setError(undefined); setNow(Date.now());
    const local = assistantCostRecord(scope).then(setRecord, () => { setRecord([]); setError('Não consegui ler o registro de custos.'); });
    const remote = readApiKey(scope.profile).then(key => key ? fetchKeyInfo(key) : null)
      .then(setInfo, failure => { setInfo(null); setError(errorMessage(failure, 'Não consegui consultar o OpenRouter.')); });
    const account = readManagementKey(scope.profile).then(key => key ? fetchCredits(key) : null)
      .then(setCredits, failure => { setCredits(undefined); setError(errorMessage(failure, 'Não consegui consultar o saldo da conta.')); });
    void Promise.all([local, remote, account]).finally(() => setLoading(false));
  };
  useEffect(load, [scope.profile, scope.account]);

  const totals = record && costTotals(record, now);
  const statuses = record && limits ? limitStatuses(record, limits, now) : [];
  const models = record ? costByModel(record, now) : [];
  const unknown = totals?.all.unknown ?? 0;
  const remote = (value: number | null | undefined) => info === undefined ? '…' : value == null ? '—' : formatCost(value);
  const cell = { width: 96, alignItems: 'flex-end' as const };

  return <>
  <ModalCard title="Controle de custos" icon="wallet-outline" close={close}>
    <ScrollView style={{ maxHeight: 560 }} contentContainerStyle={{ gap: 16 }} keyboardShouldPersistTaps="handled">
      {statuses.length > 0 && <View style={{ gap: 8 }}>
        <Txt size={13} bold muted header>Limites de uso</Txt>
        {statuses.map(status => <LimitCard key={status.kind} status={status} now={now} editing={editing === status.kind}
          edit={open => setEditing(open ? status.kind : undefined)} reset={() => setResetting(status.kind)}
          save={usd => { changeLimits({ ...limits!, [status.kind]: { ...limits![status.kind], usd } }); setEditing(undefined); }} />)}
        <Txt muted size={12}>Cada janela começa na primeira resposta depois que a anterior terminou, como no Claude. Ao atingir um limite, o Assistente não envia a próxima mensagem até a janela renovar; uma resposta em andamento termina normalmente.</Txt>
      </View>}
      {!!credits && <View accessible style={{ gap: 2, padding: 14, borderRadius: 16, backgroundColor: t.tint }}>
        <Txt size={12} bold muted>Saldo da conta no OpenRouter</Txt>
        <Txt size={28} bold>{formatCost(credits.remaining)}</Txt>
        <Txt muted size={12}>{formatCost(credits.used)} usados de {formatCost(credits.purchased)} comprados</Txt>
      </View>}
      <View accessible style={{ gap: 2, padding: 14, borderRadius: 16, backgroundColor: credits ? t.alt : t.tint }}>
        <Txt size={12} bold muted>Crédito restante da chave do Assistente</Txt>
        <Txt size={28} bold>{info === undefined ? '…' : info?.remaining != null ? formatCost(info.remaining) : info?.limit === null ? 'Sem limite' : '—'}</Txt>
        {!!info && <Txt muted size={12}>{info.limit !== null
          ? `Limite de ${formatCost(info.limit)}${info.reset && resets[info.reset] ? ` · ${resets[info.reset]}` : ''}`
          : 'A chave não tem limite de crédito: o gasto vai até o saldo da conta.'}</Txt>}
        {credits === null && <Txt muted size={12}>Para ver o saldo da conta inteira, salve a chave de gerenciamento nas configurações do Assistente.</Txt>}
      </View>

      <View style={{ gap: 2 }}>
        <View style={[s.row, { paddingVertical: 6, borderBottomWidth: 1, borderColor: t.border }]}>
          <View style={{ flex: 1 }}><Txt size={12} bold muted>Período</Txt></View>
          <View style={cell}><Txt size={12} bold muted>No Life</Txt></View>
          <View style={cell}><Txt size={12} bold muted>OpenRouter</Txt></View>
        </View>
        {periods.map(({ key, label, openRouter }) => {
          const life = totals?.[key];
          return <View key={key} accessible style={[s.row, { minHeight: 44, borderBottomWidth: 1, borderColor: t.border }]}
            accessibilityLabel={`${label}: no Life ${life ? formatCost(life.total) : 'carregando'}${life?.unknown ? `, ${life.unknown} sem o preço completo` : ''}; no OpenRouter ${remote(info?.[openRouter])}`}>
            <View style={{ flex: 1 }}><Txt bold={key === 'all'}>{label}</Txt>
              {!!life?.answers && <Txt muted size={11}>{life.answers} {life.answers === 1 ? 'resposta' : 'respostas'}</Txt>}</View>
            <View style={cell}><Txt bold>{life ? `${formatCost(life.total)}${life.unknown ? '*' : ''}` : '…'}</Txt></View>
            <View style={cell}><Txt bold>{remote(info?.[openRouter])}</Txt></View>
          </View>;
        })}
        <View style={{ marginTop: 6 }}><Txt muted size={12}>{`No Life: a soma do custo de cada resposta do Assistente ${onComputer ? 'no celular e no computador' : 'neste aparelho'}, também das conversas já apagadas com Nova. OpenRouter: tudo o que a chave gastou, em qualquer app. Dia, semana (de segunda a domingo) e mês contam em UTC, como no OpenRouter, então o dia vira às 21:00 de Brasília.`}</Txt></View>
        {unknown > 0 && <Txt muted size={12}>* {unknown} {unknown === 1 ? 'resposta veio' : 'respostas vieram'} sem o preço completo do provedor; só a parte conhecida entra na soma.</Txt>}
      </View>

      {models.length > 0 && <View style={{ gap: 6 }}>
        <Txt size={13} bold muted header>Por modelo neste mês</Txt>
        {models.map(model => <View key={model.model} style={[s.row, { gap: 12 }]}>
          <View style={{ flex: 1 }}><Txt lines={1}>{shortModel(model.model)}</Txt>
            <Txt muted size={11}>{model.answers} {model.answers === 1 ? 'resposta' : 'respostas'}</Txt></View>
          <Txt bold>{formatCost(model.total)}</Txt>
        </View>)}
      </View>}

      <ErrorLabel message={error} />
      <Button title="Atualizar" icon="refresh-outline" variant="secondary" busy={loading} onPress={load} />
    </ScrollView>
  </ModalCard>
    {resetting && <ConfirmDialog title={`Zerar o limite ${resetting === 'session' ? 'de 5 horas' : 'da semana'}?`} icon="refresh-outline"
      description="O gasto até agora deixa de contar para este limite, e uma janela nova começa na próxima mensagem. O registro de custos continua igual."
      confirmLabel="Zerar" close={() => setResetting(undefined)}
      confirm={() => { const at = Date.now(); changeLimits({ ...limits!, [resetting]: { ...limits![resetting], resetAt: at } }); setNow(at); setResetting(undefined); }} />}
  </>;
}
