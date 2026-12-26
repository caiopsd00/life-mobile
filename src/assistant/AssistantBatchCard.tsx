import { DateTime } from 'luxon';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { frequencies, onClock, weekdayLabels, type Calendar, type Entry } from '../../core/model';
import { Button, Card, Icon, Txt, s, useTheme, type IconName } from '../ui';
import { batchSummary, type BatchItem, type BatchProposal } from '../../core/assistant/batch';
import { DetailsToggle, ProposalAlerts } from './EntryDetails';
import { newRepeat } from '../../core/assistant/entryText';
import { useProposalAlerts } from './useProposalAlerts';

const operationIcon: Record<BatchItem['operation'], IconName> = { create: 'add-circle-outline', edit: 'create-outline', delete: 'trash-outline' };
const operationName: Record<BatchItem['operation'], string> = { create: 'Criar', edit: 'Editar', delete: 'Excluir' };
const collapsedCount = 8;
const none: BatchItem[] = [];

function when(saved: Entry) {
  const entry = onClock(saved);
  const start = DateTime.fromISO(entry.startDay).setLocale('pt-BR');
  const day = start.toFormat(start.hasSame(DateTime.local(), 'year') ? 'ccc, dd/MM' : 'ccc, dd/MM/yyyy');
  if (entry.kind === 'alarm') {
    const days = entry.frequency === 'daily' ? 'Todos os dias'
      : entry.frequency === 'weekly' && entry.weekdays.length ? entry.weekdays.map(value => weekdayLabels[value - 1]).join(', ') : `Uma vez · ${day}`;
    return `${entry.startTime} · ${days}`;
  }
  const time = entry.allDay ? 'Dia inteiro' : `${entry.startTime}–${entry.endTime}`;
  const repeat = entry.frequency !== 'none' ? ` · ${frequencies[entry.frequency]}` : '';
  return `${day} · ${time}${repeat}`;
}

function Badge({ label, icon }: { label: string; icon: IconName }) {
  const t = useTheme();
  return <View style={[s.row, { gap: 3, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, backgroundColor: t.alt }]}>
    <Icon name={icon} size={11} color={t.muted} /><Txt size={11} muted>{label}</Txt>
  </View>;
}

function ItemRow({ item, selected, toggle, resolved, alerts, calendars }: {
  item: BatchItem; selected: boolean; toggle?: () => void; resolved: boolean; alerts: string[]; calendars: Calendar[];
}) {
  const t = useTheme();
  const entry = item.entry ?? item.before;
  const blocked = !!item.problem;
  const outcome = item.outcome;
  const tone = item.operation === 'delete' ? t.danger : t.accent;
  const status: { icon: IconName; color: string } = outcome?.state === 'applied' ? { icon: 'checkmark-circle', color: t.accent }
    : outcome?.state === 'failed' ? { icon: 'alert-circle', color: t.danger }
    : outcome ? { icon: 'remove-circle-outline', color: t.muted }
    : blocked ? { icon: 'ban-outline', color: t.danger }
    : { icon: selected ? 'checkbox' : 'square-outline', color: selected ? t.accent : t.muted };
  const changes = item.changes ?? [];
  const title = entry?.title || (item.operation === 'create' ? changes[0] : undefined) || item.targetId || 'Registro';
  return <View style={{ borderTopWidth: 1, borderColor: t.border, opacity: !resolved && !selected && !blocked ? 0.6 : 1 }}>
  <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: !toggle }} disabled={!toggle}
    accessibilityLabel={`${operationName[item.operation]} ${title}${blocked ? `. Bloqueado: ${item.problem}` : ''}${alerts.map(alert => `. ${alert}`).join('')}`}
    onPress={toggle} android_ripple={toggle ? { color: t.tint } : undefined}
    style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, paddingHorizontal: 4 }}>
    <Icon name={status.icon} size={22} color={status.color} />
    <View style={{ flex: 1, gap: 3 }}>
      <View style={[s.row, { gap: 6 }]}>
        <Icon name={operationIcon[item.operation]} size={15} color={tone} />
        <View style={{ flexShrink: 1 }}><Txt bold size={14} lines={2}>{title}</Txt></View>
      </View>
      {entry && <Txt size={12} muted>{when(item.entry ?? entry)}</Txt>}
      {(item.calendarName || item.google || item.series) && <View style={[s.row, { gap: 5, flexWrap: 'wrap' }]}>
        {!!item.calendarName && <Badge icon="calendar-outline" label={item.calendarName} />}
        {item.google && <Badge icon="logo-google" label="Vai ao Google após aprovar" />}
        {item.series && item.operation !== 'create' && <Badge icon="repeat-outline" label="Toda a série" />}
      </View>}
      {item.operation === 'edit' && changes.map(change => <Txt key={change} size={12}>{change}</Txt>)}
      {blocked && <Txt size={12} color={t.danger}>{item.problem}</Txt>}
      {!!outcome?.message && <Txt size={12} color={outcome.state === 'failed' ? t.danger : t.muted}>{outcome.message}</Txt>}
      <ProposalAlerts alerts={alerts} />
    </View>
  </Pressable>
  {entry && <View style={{ paddingLeft: 36 }}><DetailsToggle entry={entry} calendars={calendars} newRepeat={!!item.entry && !!item.before && newRepeat(item.before, item.entry)} /></View>}
  </View>;
}

/** Many proposed changes, approved together or item by item. Nothing is written before "Aprovar". */
export function AssistantBatchCard({ batch, calendars, disabled, unmarked, unmark, approve, deny }: {
  batch: BatchProposal; calendars: Calendar[]; disabled: boolean; approve: (indexes: number[]) => void; deny: () => void;
  /** The items the user left out, kept while the card is not decided. */
  unmarked?: number[]; unmark: (indexes: number[]) => void;
}) {
  const t = useTheme();
  const pending = batch.state === 'pending';
  const usable = useMemo(() => batch.items.flatMap((item, index) => item.problem ? [] : [index]), [batch.items]);
  const chosen = useMemo(() => new Set(usable.filter(index => !unmarked?.includes(index))), [usable, unmarked]);
  const choose = (next: Set<number>) => unmark(usable.filter(index => !next.has(index)));
  const [expanded, setExpanded] = useState(false);
  const alertsOf = useProposalAlerts(pending ? batch.items : none, chosen, calendars);
  // An item with something to notice is never folded away.
  const shown = [...batch.items.keys()].filter(index => expanded || index < collapsedCount || pending && alertsOf(index).length > 0);
  const summary = batchSummary(batch.items);
  const all = chosen.size === usable.length;
  const deletes = [...chosen].some(index => batch.items[index]?.operation === 'delete');
  const google = [...chosen].some(index => batch.items[index]?.google);
  const toggle = (index: number) => {
    const next = new Set(chosen);
    if (next.has(index)) next.delete(index); else next.add(index);
    choose(next);
  };

  return <Card>
    <View style={[s.row, { gap: 8 }]}>
      <Icon name="layers-outline" size={20} color={t.accent} />
      <View style={{ flex: 1 }}>
        <Txt bold size={15}>{pending ? 'Revise e aprove' : batch.state === 'denied' ? 'Proposta recusada'
          : batch.items.some(item => item.outcome?.state === 'undone') ? 'Proposta desfeita' : 'Proposta aprovada'}</Txt>
        <Txt size={12} muted>{summary.text ? summary.text.charAt(0).toUpperCase() + summary.text.slice(1) : 'Nenhum item válido'}
          {summary.blocked ? ` · ${summary.blocked} bloqueado(s)` : ''}</Txt>
      </View>
      {pending && usable.length > 1 && <Pressable accessibilityRole="button" disabled={disabled} hitSlop={8}
        onPress={() => choose(all ? new Set() : new Set(usable))}>
        <Txt size={13} bold color={t.accent}>{all ? 'Desmarcar todos' : 'Marcar todos'}</Txt>
      </Pressable>}
    </View>
    <View>
      {shown.map(index => { const item = batch.items[index]!; return <ItemRow key={`${index}:${item.targetId ?? item.entry?.id ?? ''}`} item={item} resolved={!pending} calendars={calendars}
        alerts={pending && !item.problem ? alertsOf(index) : []}
        selected={pending ? chosen.has(index) : item.outcome?.state === 'applied'}
        toggle={pending && !item.problem && !disabled ? () => toggle(index) : undefined} />; })}
    </View>
    {(expanded || shown.length < batch.items.length) && batch.items.length > collapsedCount && <Button variant="secondary" title={expanded ? 'Mostrar menos' : `Mostrar todos (${batch.items.length})`}
      onPress={() => setExpanded(value => !value)} />}
    {!!batch.result && <Txt size={13} muted>{batch.result}</Txt>}
    {pending && <>
      {google && <Txt size={12} muted>Os itens do Google só são enviados ao Google Agenda depois que você aprovar. E-mails de convidados ficam só no Life.</Txt>}
      <Button title={chosen.size ? `Aprovar ${chosen.size === usable.length && usable.length > 1 ? 'todas' : 'selecionadas'} (${chosen.size})` : 'Selecione o que aprovar'}
        icon="checkmark-done-outline" variant={deletes ? 'danger' : 'primary'} disabled={disabled || !chosen.size}
        onPress={() => approve([...chosen].sort((a, b) => a - b))} />
      <Button title="Recusar tudo" variant="secondary" disabled={disabled} onPress={deny} />
    </>}
  </Card>;
}
