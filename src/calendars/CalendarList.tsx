import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, ScrollView, View } from 'react-native';
import { calendarNotifies, canCreateIn, creationCalendars, type Calendar } from '../../core/model';
import { onComputer, withMouse } from '../shared/pointer';
import { Button, Card, ChoiceField, ErrorLabel, Icon, IconButton, SettingsGroup, Txt, s, useTheme, type IconName } from '../ui';

const rowHeight = 74;
const rowGap = 8;
const step = rowHeight + rowGap;

/** Where an agenda comes from, in the words the user sees in the list. */
export function calendarOrigin(calendar: Calendar) {
  if (calendar.googleSource) {
    const account = calendar.googleWriteAccount ?? calendar.googleReadAccount;
    return calendar.googleWritable ? `Google${account ? ` · ${account}` : ''}` : 'Google · somente leitura';
  }
  return calendar.imported ? 'Importada · somente leitura' : 'Agenda local';
}

export function CalendarList({ calendars, open, add, connectGoogle, reorder, choosePreferred }: {
  calendars: Calendar[]; open: (calendar: Calendar) => void; add: () => void;
  /** Without it, a Google account is connected elsewhere: on the phone. */
  connectGoogle?: () => void;
  reorder: (ids: string[]) => Promise<void>; choosePreferred: (id: string | null) => Promise<void>;
}) {
  const t = useTheme();
  const [order, setOrder] = useState(() => calendars.map(calendar => calendar.id));
  const [drag, setDrag] = useState<{ id: string; from: number; to: number }>();
  const [error, setError] = useState<string>();
  // Bumped on every drop: the rows are drawn fresh, so no offset from the drag can stay on screen.
  const [drops, setDrops] = useState(0);
  const offset = useRef(new Animated.Value(0)).current;
  // Every row stays bound to an animated value: switching a row from an animated offset to a plain number
  // leaves the old offset on screen in Android, which kept the dropped agenda out of place.
  const resting = useRef(new Map<string, Animated.Value>()).current;
  const restingFor = (id: string, value: number) => {
    let animated = resting.get(id);
    if (!animated) resting.set(id, animated = new Animated.Value(value));
    else animated.setValue(value);
    return animated;
  };
  useEffect(() => { if (!drag) setOrder(calendars.map(calendar => calendar.id)); }, [calendars, drag]);
  const byId = useMemo(() => new Map(calendars.map(calendar => [calendar.id, calendar])), [calendars]);
  const list = order.map(id => byId.get(id)).filter((calendar): calendar is Calendar => !!calendar);
  const choices = creationCalendars(list);
  const preferred = choices.find(calendar => calendar.preferred);

  const save = (ids: string[]) => {
    setError(undefined);
    setOrder(ids);
    void reorder(ids).catch(() => { setError('Não consegui salvar a ordem das agendas.'); setOrder(calendars.map(calendar => calendar.id)); });
  };
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= order.length) return;
    const ids = [...order];
    ids.splice(to, 0, ...ids.splice(from, 1));
    save(ids);
  };
  const latest = useRef({ order, move });
  latest.current = { order, move };
  const dragging = useRef<{ id: string; from: number; to: number }>(null);
  const handleFor = useMemo(() => {
    const handles = new Map<string, ReturnType<typeof PanResponder.create>>();
    return (id: string) => {
      let handle = handles.get(id);
      if (!handle) handles.set(id, handle = PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          const from = latest.current.order.indexOf(id);
          dragging.current = { id, from, to: from };
          offset.setValue(0);
          setDrag(dragging.current);
        },
        onPanResponderMove: (_, gesture) => {
          const current = dragging.current;
          if (!current) return;
          offset.setValue(gesture.dy);
          const to = Math.max(0, Math.min(latest.current.order.length - 1, current.from + Math.round(gesture.dy / step)));
          if (to !== current.to) setDrag(dragging.current = { ...current, to });
        },
        onPanResponderRelease: () => finish(),
        onPanResponderTerminate: () => finish(),
      }));
      return handle;
    };
    function finish() {
      const current = dragging.current;
      dragging.current = null;
      if (!current) return;
      // JS driver on purpose: a native-driven transform is not cleared when the row stops being dragged.
      Animated.timing(offset, { toValue: (current.to - current.from) * step, duration: 120, useNativeDriver: false }).start(() => {
        latest.current.move(current.from, current.to);
        offset.setValue(0);
        setDrag(undefined);
        setDrops(count => count + 1);
      });
    }
  }, [offset]);

  // Rows between the old and new place make room for the dragged agenda.
  const shift = (index: number) => {
    if (!drag || index === drag.from) return 0;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -step;
    if (drag.to < drag.from && index >= drag.to && index < drag.from) return step;
    return 0;
  };

  return <ScrollView scrollEnabled={!drag} contentContainerStyle={[s.body, { gap: 14 }]}>
    {!calendars.length ? <Card><Txt bold>Nenhuma agenda ainda</Txt>
      <Txt muted>{connectGoogle ? 'Conecte o Google Agenda ou crie' : 'Crie'} uma agenda local para começar a adicionar compromissos.</Txt></Card> : <SettingsGroup title="Novos compromissos">
      {choices.length ? <ChoiceField row icon="star-outline" label="Agenda preferencial" value={preferred?.id ?? ''}
        options={[{ id: '', label: 'Primeira agenda visível' }, ...choices.map(calendar => ({ id: calendar.id, label: calendar.name,
          leading: <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: calendar.color }} /> }))]}
        change={id => { setError(undefined); void choosePreferred(id || null).catch(() => setError('Não consegui salvar a agenda preferencial.')); }} />
        : <View style={{ padding: 16, gap: 8 }}>
          <Txt bold>Nenhuma agenda recebe compromissos</Txt>
          <Txt muted size={13}>Compromissos novos vão para agendas do Google com envio autorizado ou para agendas criadas no Life.</Txt>
          <View style={s.wrap}>{connectGoogle && <Button title="Autorizar no Google" icon="logo-google" variant="secondary" onPress={connectGoogle} />}
            <Button title="Criar agenda local" icon="add" variant="secondary" onPress={add} /></View>
        </View>}
    </SettingsGroup>}
    <ErrorLabel message={error} />
    {!!list.length && <View style={{ gap: 6 }}>
      <View style={[s.between, { flexWrap: 'wrap' }]}>
        <Txt bold size={13} color={t.muted}>MINHAS AGENDAS</Txt>
        {list.length > 1 && <View style={[s.row, { gap: 4 }]}><Txt size={12} muted>{withMouse ? 'Pegue' : 'Segure'}</Txt>
          <Icon name="reorder-three-outline" size={16} color={t.muted} /><Txt size={12} muted>e arraste para ordenar</Txt></View>}
      </View>
      <View style={{ height: list.length * step - rowGap }}>
        {list.map((calendar, index) => {
          const lifted = drag?.id === calendar.id;
          return <Animated.View key={`${calendar.id}:${drops}`} style={{ position: 'absolute', left: 0, right: 0, top: index * step, height: rowHeight,
            zIndex: lifted ? 2 : 1, elevation: lifted ? 8 : 0,
            transform: [{ translateY: lifted ? offset : restingFor(calendar.id, shift(index)) }, { scale: lifted ? 1.02 : 1 }] }}>
            <CalendarRow calendar={calendar} lifted={lifted} open={() => open(calendar)} handle={handleFor(calendar.id).panHandlers}
              position={`${index + 1} de ${list.length}`} moveUp={index > 0 ? () => move(index, index - 1) : undefined}
              moveDown={index < list.length - 1 ? () => move(index, index + 1) : undefined} />
          </Animated.View>;
        })}
      </View>
      <Txt size={12} muted>A ordem vale para a lista de agendas, os filtros e a escolha da agenda dos compromissos.</Txt>
    </View>}
    {!connectGoogle && <Txt size={12} muted>Conectar uma conta do Google e mudar as permissões dela é no celular, em Agendas.</Txt>}
    <Button title="Nova agenda local" icon="add" onPress={add} />
  </ScrollView>;
}

function CalendarRow({ calendar, lifted, open, handle, position, moveUp, moveDown }: {
  calendar: Calendar; lifted: boolean; open: () => void; handle: object; position: string; moveUp?: () => void; moveDown?: () => void;
}) {
  const t = useTheme();
  const badges: { icon: IconName; label: string }[] = [
    ...(calendar.preferred && canCreateIn(calendar) ? [{ icon: 'star' as const, label: 'Preferencial' }] : []),
    ...(calendar.outOfOffice ? [{ icon: 'briefcase-outline' as const, label: 'Fora do escritório' }] : []),
    ...(!calendarNotifies(calendar) ? [{ icon: 'notifications-off-outline' as const, label: 'Sem notificações' }] : []),
  ];
  const actions = [...(moveUp ? [{ name: 'moveUp', label: 'Mover para cima' }] : []), ...(moveDown ? [{ name: 'moveDown', label: 'Mover para baixo' }] : [])];
  return <View style={[s.row, { height: rowHeight, gap: 0, borderRadius: 16, borderWidth: 1, overflow: 'hidden',
    borderColor: lifted ? t.accent : t.border, backgroundColor: t.surface }]}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${calendar.name}, ${calendarOrigin(calendar)}${badges.map(badge => `, ${badge.label}`).join('')}, posição ${position}`}
      accessibilityHint="Abre as configurações da agenda" accessibilityActions={actions}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'moveUp') moveUp?.(); else moveDown?.(); }}
      onPress={open} android_ripple={{ color: t.tint }} style={[s.row, { flex: 1, height: '100%', paddingLeft: 14, gap: 12 }]}>
      <View style={{ width: 6, alignSelf: 'stretch', marginVertical: 14, borderRadius: 3, backgroundColor: calendar.color }} />
      <View style={{ flex: 1, gap: 3 }}>
        <Txt bold size={16} lines={1}>{calendar.name}</Txt>
        <View style={[s.row, { gap: 8 }]}>
          <View style={{ flexShrink: 1 }}><Txt size={12} muted lines={1}>{calendarOrigin(calendar)}</Txt></View>
          {badges.map(badge => <Icon key={badge.label} name={badge.icon} size={13} color={badge.icon === 'star' ? t.accent : t.muted} />)}
        </View>
      </View>
      <Icon name="chevron-forward" size={16} color={t.muted} />
    </Pressable>
    {onComputer && <><IconButton icon="chevron-up" label={`Mover ${calendar.name} para cima`} onPress={() => moveUp?.()} />
      <IconButton icon="chevron-down" label={`Mover ${calendar.name} para baixo`} onPress={() => moveDown?.()} /></>}
    <View {...handle} accessible={false} hitSlop={{ left: 6, right: 6 }}
      style={{ width: 48, height: '100%', alignItems: 'center', justifyContent: 'center', borderLeftWidth: 1, borderColor: t.border }}>
      <Icon name="reorder-three-outline" size={24} color={lifted ? t.accent : t.muted} />
    </View>
  </View>;
}
