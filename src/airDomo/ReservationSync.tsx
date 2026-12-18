import { randomUUID } from 'expo-crypto';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { Calendar, CreationDefaults, Entry } from '../model';
import { calendarDefaults } from '../settings/creationDefaults';
import * as db from '../storage';
import { Button, ChoiceField, ErrorLabel, s, Section, Txt } from '../ui';
import { readOwnerCalendar, saveOwnerCalendar } from './addressStore';
import { fetchBookings } from './panelApi';
import { type BookingPlan, ownerCalendar, planBookings } from './reservations';

type Step = { at: 'start' } | { at: 'fetching'; line: string } | { at: 'review'; plan: BookingPlan; problems: string[] }
  | { at: 'creating'; plan: BookingPlan; done: number } | { at: 'finished'; created: number };

/**
 * "Sincronizar reservas": the panel reads Airbnb and the Life shows what the owner's agenda lacks. Nothing is created
 * before the user confirms the list.
 */
export function ReservationSync({ address, calendars, general, revision, publish, close }: {
  address: string; calendars: Calendar[]; general: CreationDefaults; revision: number;
  publish: (entry: Entry) => Promise<void>; close: () => void;
}) {
  const [saved, setSaved] = useState<string>();
  const [step, setStep] = useState<Step>({ at: 'start' });
  const [error, setError] = useState<string>();
  useEffect(() => { void readOwnerCalendar().then(setSaved); }, []);
  const owner = ownerCalendar(calendars, saved ?? '');
  const writable = calendars.filter(calendar => calendar.googleSource && calendar.googleWritable);

  const search = async (calendar: Calendar) => {
    setError(undefined);
    setStep({ at: 'fetching', line: 'Pedindo ao painel' });
    try {
      const bookings = await fetchBookings(address, line => setStep({ at: 'fetching', line }));
      const days = [...bookings.reservations, ...bookings.blocks];
      const agenda = days.length ? await db.loadEntriesBetween(days.map(item => item.checkIn).sort()[0]!, days.map(item => item.checkOut).sort().at(-1)!, revision) : [];
      setStep({ at: 'review', plan: planBookings(bookings, calendar, calendarDefaults(general, calendar), agenda, randomUUID), problems: bookings.problems });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setStep({ at: 'start' });
    }
  };
  const create = async (plan: BookingPlan) => {
    setError(undefined);
    let done = 0;
    try {
      for (const booking of plan.create) {
        setStep({ at: 'creating', plan, done });
        await publish(booking.entry);
        done++;
      }
      setStep({ at: 'finished', created: done });
    } catch (problem) {
      setError(`Criei ${done} de ${plan.create.length}. ${problem instanceof Error ? problem.message : String(problem)}`);
      setStep({ at: 'review', plan: { ...plan, create: plan.create.slice(done) }, problems: [] });
    }
  };

  if (saved === undefined) return null;
  return <ScrollView contentContainerStyle={s.body}>
    {!writable.length ? <Txt muted>Autorize o envio de eventos para uma agenda do Google em Agendas → Google Agenda.</Txt> :
      <ChoiceField row icon="calendar-outline" label="Agenda do dono" value={owner?.id ?? ''}
        options={writable.map(calendar => ({ id: calendar.id, label: calendar.name }))}
        change={id => { setSaved(id); void saveOwnerCalendar(id); }} />}
    <ErrorLabel message={error} />
    {step.at === 'start' && <>
      <Txt muted>Busca no Airbnb as reservas e os bloqueios de hoje em diante e mostra o que falta nesta agenda, das 14:00 da entrada às 11:00 da saída.</Txt>
      <Button title="Buscar reservas" icon="sync-outline" disabled={!owner} onPress={() => owner && void search(owner)} />
      <Button title="Voltar ao painel" variant="secondary" onPress={close} />
    </>}
    {step.at === 'fetching' && <>
      <Txt muted>{step.line}</Txt>
      <Button title="Buscando" busy onPress={() => undefined} />
    </>}
    {(step.at === 'review' || step.at === 'creating') && <>
      {step.plan.create.length ? <Section title={`Vou criar ${step.plan.create.length} em ${owner?.name ?? 'Dono'}`}>
        {step.plan.create.map(booking => <Txt key={booking.entry.id}>{booking.label}</Txt>)}
      </Section> : <Txt>A agenda já tem todas as reservas e bloqueios.</Txt>}
      {!!step.plan.present.length && <Section title="Já estavam na agenda">
        {step.plan.present.map(label => <Txt key={label} muted>{label}</Txt>)}
      </Section>}
      {step.at === 'review' && !!step.problems.length && <Section title="Ficaram de fora">
        {step.problems.map(problem => <Txt key={problem} muted>{problem}</Txt>)}
      </Section>}
      <View style={{ gap: 8 }}>
        {!!step.plan.create.length && <Button title={step.at === 'creating' ? `Criando ${step.done + 1} de ${step.plan.create.length}` : `Criar ${step.plan.create.length} na agenda`}
          busy={step.at === 'creating'} onPress={() => step.at === 'review' && void create(step.plan)} />}
        {step.at === 'review' && <Button title="Cancelar" variant="secondary" onPress={() => setStep({ at: 'start' })} />}
      </View>
    </>}
    {step.at === 'finished' && <>
      <Txt>{step.created ? `Criei ${step.created} ${step.created === 1 ? 'compromisso' : 'compromissos'} em ${owner?.name ?? 'Dono'}. Eles aparecem no Cronograma.` : 'Nada para criar.'}</Txt>
      <Button title="Voltar ao painel" onPress={close} />
    </>}
  </ScrollView>;
}
