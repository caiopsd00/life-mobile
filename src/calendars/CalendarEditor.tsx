import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { type Calendar, calendarGroup, calendarNotifies, canCreateIn, type CreationDefaults, type SavedDefaults } from '../../core/model';
import { calendarDefaults, customizedDefaults } from '../../core/settings/creationDefaults';
import { AlarmDefaultsFields, EventDefaultsFields } from '../settings/DefaultsFields';
import { saveError } from '../../core/shared/text';
import { Button, ConfirmDialog, Field, Fold, FormActions, Icon, s, Section, SettingsGroup, Toggle, Txt, useTheme } from '../ui';
import { onComputer } from '../shared/pointer';
import { Colors } from './CalendarFields';
import { calendarOrigin } from './CalendarList';

export function CalendarEditor({ original, calendars, general, useCount, existing, save, remove, close }: {
  original: Calendar; calendars: Calendar[];
  /** The defaults of every agenda, which this one can replace. */
  general: CreationDefaults;
  useCount: number; existing: boolean; save: (c: Calendar) => Promise<void>; remove: () => Promise<void>; close: () => void;
}) {
  const t = useTheme();
  const [draft, set] = useState(original);
  const creatable = canCreateIn(draft);
  const notifies = calendarNotifies(draft);
  const contact = calendarGroup(draft) === 'contacts';
  const otherOutOfOffice = calendars.find(calendar => calendar.outOfOffice && calendar.id !== draft.id);
  const otherPreferred = calendars.find(calendar => calendar.preferred && calendar.id !== draft.id && canCreateIn(calendar)); const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const defaults = calendarDefaults(general, draft);
  const changeDefaults = (change: SavedDefaults) => set(d => ({ ...d, defaults: customizedDefaults(general, d, change) }));
  // Copies of a file receive nothing new, so nothing would ever use their defaults.
  const receives = creatable || !!draft.googleSource;
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(undefined);
    try { await run(); close(); } catch (e) { setError(saveError(e)); } finally { setBusy(false); }
  };
  return <View style={s.screen}><ScrollView style={s.screen} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    <Section title="Dados da agenda"><Field label="Nome" value={draft.name} onChangeText={name => set(d => ({ ...d, name }))} maxLength={60} autoFocus={onComputer && !draft.name} />
      <Colors value={draft.color} change={color => set(d => ({ ...d, color }))} />
    </Section>
    <View style={[s.row, { gap: 10, paddingHorizontal: 4 }]}>
      <Icon name={draft.googleSource ? 'logo-google' : draft.imported ? 'document-text-outline' : 'phone-portrait-outline'} size={18} color={t.muted} />
      <View style={{ flex: 1 }}><Txt size={13} muted>{calendarOrigin(draft)}{creatable ? '' : '. Mostra os eventos, mas não recebe compromissos novos.'}</Txt></View>
    </View>
    <SettingsGroup title="Uso da agenda">
      {creatable && <Toggle icon="star-outline" label="Agenda preferencial" value={!!draft.preferred} onChange={preferred => set(d => ({ ...d, preferred }))}
        hint={draft.preferred || !otherPreferred ? 'Compromissos novos começam nesta agenda.' : `Hoje é ${otherPreferred.name}. Ativar aqui troca a preferencial.`} />}
      <Toggle icon="notifications-outline" label="Notificações" value={notifies} onChange={notify => set(d => ({ ...d, notify }))}
        hint={!notifies ? `Nenhum compromisso desta agenda notifica no Life.${draft.googleSource ? ' Nada muda no Google Agenda.' : ''} Os despertadores continuam tocando.`
          : 'Os compromissos desta agenda notificam no Life.'} />
      <Toggle icon="briefcase-outline" label="Afetada pelo Fora do escritório" value={!!draft.outOfOffice}
        onChange={outOfOffice => set(d => ({ ...d, outOfOffice }))}
        hint={draft.outOfOffice || !otherOutOfOffice ? 'O Fora do escritório é registrado nesta agenda. Só uma agenda pode ter esta opção.'
          : `Hoje é ${otherOutOfOffice.name}. Só uma agenda pode ter esta opção: ativar aqui troca a agenda.`} />
    </SettingsGroup>
    {receives && <Fold title="Padrão de criação" summary={draft.defaults ? 'Personalizado' : contact ? 'Sem notificação nem despertador' : 'Segue o padrão geral'}
      open={defaultsOpen} toggle={() => setDefaultsOpen(open => !open)}>
      <Txt muted size={12}>{draft.googleSource
        ? `Vale para os compromissos novos desta agenda: ${creatable ? 'os criados no Life e ' : ''}os que chegarem do Google Agenda. Os que chegam mantêm a duração e os lembretes do Google, e o resto fica só no Life.`
        : 'Vale para os compromissos novos desta agenda.'} {contact ? 'Por ser a agenda de um contato, começa sem notificação e sem despertador. O resto que você não mudar segue o padrão geral.'
          : 'O que você não mudar aqui segue o padrão geral.'}</Txt>
      {!notifies && defaults.event.notify && <Txt size={12} color={t.danger}>As notificações desta agenda estão desativadas em Uso da agenda. Ligue lá para elas aparecerem.</Txt>}
      <EventDefaultsFields title="Compromisso" defaults={defaults} change={changeDefaults} onlyArrivals={!creatable} />
      <AlarmDefaultsFields title="Despertador do compromisso" defaults={defaults} change={changeDefaults} />
      {draft.defaults && <Button title={contact ? 'Voltar ao padrão' : 'Voltar ao padrão geral'} icon="refresh-outline" variant="secondary"
        onPress={() => set(d => ({ ...d, defaults: undefined }))} />}
    </Fold>}
  </ScrollView>
  <FormActions error={error}>
    <View style={s.wrap}>
      {existing && !draft.googleSource && <Button variant="danger" title="Excluir agenda" disabled={busy} onPress={() => {
        if (useCount) { setError('Mova ou exclua os compromissos desta agenda antes de excluí-la.'); return; }
        setConfirmRemoval(true);
      }} />}
      <Button title="Salvar agenda" busy={busy} style={{ flexGrow: 1 }}
        onPress={() => { if (!draft.name.trim()) setError('Informe um nome.'); else void action(() => save({ ...draft, name: draft.name.trim() })); }} />
    </View>
  </FormActions>
  {confirmRemoval && <ConfirmDialog title="Excluir agenda?" description={draft.name} confirmLabel="Excluir" danger icon="trash-outline"
    close={() => setConfirmRemoval(false)} confirm={() => void action(remove)} />}
  </View>;
}
