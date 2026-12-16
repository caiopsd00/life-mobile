import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { Button, Card, FormActions, Icon, SettingsGroup, Txt, s, useTheme } from '../ui';
import { alarmReviewFields, eventReviewFields, reviewable, type ReviewField, type ReviewItem } from './review';

/** First step of a review: what to see and edit in each item. Only these fields show up along the queue. */
export function ReviewSetup({ alarms, items, initial, start }: {
  alarms: boolean;
  /** Undefined while the queue loads. */
  items?: ReviewItem[];
  initial: ReviewField[]; start: (fields: ReviewField[]) => void;
}) {
  const t = useTheme();
  const [chosen, setChosen] = useState(initial);
  const count = items?.filter(item => reviewable(item, chosen)).length ?? 0;
  const [one, many] = alarms ? ['despertador', 'despertadores'] : ['compromisso', 'compromissos'];
  if (items && !items.length) return <View style={[s.screen, s.body]}><Card>
    <Txt bold>{`Nenhum ${one} para revisar`}</Txt>
    <Txt muted>A revisão mostra o que aparece nesta tela com os filtros atuais.</Txt>
  </Card></View>;
  return <View style={s.screen}>
    <ScrollView style={s.screen} contentContainerStyle={s.body}>
      <View style={{ gap: 2, paddingHorizontal: 4 }}>
        <Txt size={20} bold header>O que você quer ajustar?</Txt>
        <Txt muted size={13}>{`Cada ${one} mostra o nome, o horário e só o que você marcar aqui.`}</Txt>
      </View>
      <SettingsGroup>{(alarms ? alarmReviewFields : eventReviewFields).map(({ id, label, icon }) => {
        const checked = chosen.includes(id);
        return <Pressable key={id} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked }} android_ripple={{ color: t.tint }}
          onPress={() => setChosen(checked ? chosen.filter(item => item !== id) : [...chosen, id])}
          style={[s.row, { minHeight: 52, paddingHorizontal: 16, gap: 12 }]}>
          <Icon name={icon} size={21} color={t.accent} />
          <View style={s.screen}><Txt bold>{label}</Txt></View>
          <Icon name={checked ? 'checkbox' : 'square-outline'} size={21} color={checked ? t.accent : t.muted} />
        </Pressable>;
      })}</SettingsGroup>
    </ScrollView>
    <FormActions>
      {items ? <Button title={!chosen.length ? 'Marque o que quer ajustar' : `Revisar ${count} ${count === 1 ? one : many}`} disabled={!count} onPress={() => start(chosen)} />
        : <ActivityIndicator color={t.accent} />}
    </FormActions>
  </View>;
}
