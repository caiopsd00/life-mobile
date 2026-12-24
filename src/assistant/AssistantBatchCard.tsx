import { DateTime } from 'luxon';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { frequencies, onClock, weekdayLabels, type Entry } from '../model';
import { Button, Card, Icon, Txt, s, useTheme, type IconName } from '../ui';
import { batchSummary, type BatchItem, type BatchProposal } from './batch';
import { readChoice, saveChoice } from './batchChoice';

const operationIcon: Record<BatchItem['operation'], IconName> = { create: 'add-circle-outline', edit: 'create-outline', delete: 'trash-outline' };
const operationName: Record<BatchItem['operation'], string> = { create: 'Criar', edit: 'Editar', delete: 'Excluir' };
const collapsedCount = 8;

function when(saved: Entry) {
  const entry = onClock(saved);
  const day = DateTime.fromISO(entry.startDay).setLocale('pt-BR').toFormat("ccc, dd/MM");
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

function ItemRow({ item, selected, toggle, resolved }: { item: BatchItem; selected: boolean; toggle?: () => void; resolved: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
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
  const visibleChanges = open ? changes : changes.slice(0, 3);
  const title = entry?.title || (item.operation === 'create' ? changes[0] : undefined) || item.targetId || 'Registro';
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: !toggle }} disabled={!toggle}
    accessibilityLabel={`${operationName[item.operation]} ${title}${blocked ? `. Bloqueado: ${item.problem}` : ''}`}
    onPress={toggle} android_ripple={toggle ? { color: t.tint } : undefined}
    style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, paddingHorizontal: 4, borderTopWidth: 1, borderColor: t.border,
      opacity: !resolved && !selected && !blocked ? 0.6 : 1 }}>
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
      {item.operation === 'edit' && visibleChanges.map(change => <Txt key={change} size={12}>{change}</Txt>)}
      {item.operation === 'edit' && changes.length > 3 && <Pressable onPress={() => setOpen(value => !value)} hitSlop={6}>
        <Txt size={12} color={t.accent}>{open ? 'Mostrar menos' : `Mais ${changes.length - 3} mudança(s)`}</Txt>
      </Pressable>}
      {blocked && <Txt size={12} color={t.danger}>{item.problem}</Txt>}
      {!!outcome?.message && <Txt size={12} color={outcome.state === 'failed' ? t.danger : t.muted}>{outcome.message}</Txt>}
    </View>
  </Pressable>;
}

/** Many proposed changes, approved together or item by item. Nothing is written before "Aprovar". */
export function AssistantBatchCard({ messageId, batch, disabled, approve, deny }: {
  messageId: number; batch: BatchProposal; disabled: boolean; approve: (indexes: number[]) => void; deny: () => void;
}) {
  const t = useTheme();
  const pending = batch.state === 'pending';
  const usable = useMemo(() => batch.items.flatMap((item, index) => item.problem ? [] : [index]), [batch.items]);
  const [chosen, setChosen] = useState(() => readChoice(messageId, usable));
  const choose = (next: Set<number>) => { saveChoice(messageId, usable, next); setChosen(next); };
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? batch.items : batch.items.slice(0, collapsedCount);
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
        <Txt bold size={15}>{pending ? 'Revise e aprove' : batch.state === 'denied' ? 'Proposta recusada' : 'Proposta aprovada'}</Txt>
        <Txt size={12} muted>{summary.text ? summary.text.charAt(0).toUpperCase() + summary.text.slice(1) : 'Nenhum item válido'}
          {summary.blocked ? ` · ${summary.blocked} bloqueado(s)` : ''}</Txt>
      </View>
      {pending && usable.length > 1 && <Pressable accessibilityRole="button" disabled={disabled} hitSlop={8}
        onPress={() => choose(all ? new Set() : new Set(usable))}>
        <Txt size={13} bold color={t.accent}>{all ? 'Desmarcar todos' : 'Marcar todos'}</Txt>
      </Pressable>}
    </View>
    <View>
      {shown.map((item, index) => <ItemRow key={`${index}:${item.targetId ?? item.entry?.id ?? ''}`} item={item} resolved={!pending}
        selected={pending ? chosen.has(index) : item.outcome?.state === 'applied'}
        toggle={pending && !item.problem && !disabled ? () => toggle(index) : undefined} />)}
    </View>
    {batch.items.length > collapsedCount && <Button variant="secondary" title={expanded ? 'Mostrar menos' : `Mostrar todos (${batch.items.length})`}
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
