import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { FilteredScreen } from '../../core/settings/displaySettings';
import { reviewTitles } from '../review/review';
import { type IconName, s, SettingRow, SettingsGroup, useTheme } from '../ui';

const tabs = [
  { id: 'calendars', label: 'Agendas' },
  { id: 'review', label: 'Revisar agendas' },
  { id: 'server', label: 'Life no servidor' },
] as const;
export type SettingsTab = (typeof tabs)[number]['id'];

const reviews: { screen: FilteredScreen; icon: IconName }[] = [
  { screen: 'agenda', icon: 'calendar-outline' }, { screen: 'timeline', icon: 'git-commit-outline' }, { screen: 'alarms', icon: 'alarm-outline' },
];

/** What is set once in a while, out of the way of the screens of every day. */
export function SettingsPage({ tab, changeTab, calendars, server, review }: {
  tab: SettingsTab; changeTab: (tab: SettingsTab) => void; calendars: ReactNode; server: ReactNode; review: (screen: FilteredScreen) => void;
}) {
  const t = useTheme();
  return <View style={s.screen}>
    <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
      {tabs.map(({ id, label }) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => changeTab(id)}
        style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 4, backgroundColor: tab === id ? t.primary : t.alt }}>
        <Text style={{ fontSize: 13, fontWeight: '700', textAlign: 'center', color: tab === id ? t.onPrimary : t.text }}>{label}</Text>
      </Pressable>)}
    </View>
    {tab === 'calendars' && calendars}
    {tab === 'review' && <ScrollView contentContainerStyle={s.body}><SettingsGroup>
      {reviews.map(({ screen, icon }) => <SettingRow key={screen} icon={icon} label={reviewTitles[screen]} onPress={() => review(screen)} />)}
    </SettingsGroup></ScrollView>}
    {tab === 'server' && server}
  </View>;
}
