import { randomUUID } from 'expo-crypto';
import { type RefObject, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { requireAgendaRead } from '../googleCalendar/sync';
import type { Calendar, CreationDefaults, Entry } from '../model';
import { calendarDefaults } from '../settings/creationDefaults';
import * as db from '../storage';
import { Button, ChoiceField, ErrorLabel, s, Section, Txt } from '../ui';
import { readDomoCalendar, saveDomoCalendar } from './addressStore';
import { type AgendaSource, markMapped, readRun } from './panelApi';
import { type AgendaPlan, bookingsAsChanges, domoCalendar, type PanelBookings, type PanelRegistration, planChanges, planDecorations, planLeft, reservationMark, writableCalendars } from './reservations';

type Step = { at: 'start' } | { at: 'comparing' } | { at: 'review'; plan: AgendaPlan; problems: string[] }
  | { at: 'applying'; plan: AgendaPlan; done: number } | { at: 'finished'; created: number; adjusted: number; removed: number };

/** A list still being applied after its screen was left: the next comparison waits for it, or what is on the way would come twice. */
let applying: Promise<void> = Promise.resolve();

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Takes a panel result to the domo's agenda: what "Reservas para a agenda" found, or the changes "Registrar não
 * mapeadas" left ready. Nothing changes before the user confirms the list; the registration learns what went in.
 */
export function ReservationSync({ address, source, calendars, general, publish, update, remove, close, back }: {
  address: string; source: AgendaSource; calendars: Calendar[]; general: CreationDefaults;
  publish: (entry: Entry) => Promise<void>; update: (entry: Entry, original: Entry) => Promise<void>; remove: (entry: Entry) => Promise<void>; close: () => void;
  /** The phone's back button, which waits while the list is applied, as the button of the screen does. */
  back: RefObject<(() => void) | null>;
}) {
  const [saved, setSaved] = useState<string>();
  const [step, setStep] = useState<Step>({ at: 'start' });
  const [error, setError] = useState<string>();
  useEffect(() => { void readDomoCalendar().then(setSaved); }, []);
  const busy = step.at === 'applying';
  useEffect(() => { back.current = busy ? () => undefined : close; });
  const domo = domoCalendar(calendars, saved ?? '');
  const writable = writableCalendars(calendars);
  // Only the manual flow's registration learns what went in; the test stages leave it as it is.
  const registration = source.stage === 'register';
  const everything = source.stage === 'sync';

  const compare = async (calendar: Calendar) => {
    setError(undefined);
    setStep({ at: 'comparing' });
    try {
      await applying;
      await requireAgendaRead(calendar.googleSource!);
      const { revision } = await db.loadOverview();
      const { changes, decorations, problems } = everything
        ? await readRun<PanelBookings>(address, source).then(data => ({ changes: bookingsAsChanges(data), decorations: [], problems: data.problems }))
        : await readRun<PanelRegistration>(address, source).then(data => ({ changes: data.agenda, decorations: data.decorations ?? [], problems: data.problems }));
      const days = [...changes.flatMap(change => [change, ...change.before ? [change.before] : []]), ...decorations.map(item => ({ checkIn: item.day, checkOut: item.day }))];
      // By the days, what he wrote by hand; by the code, also what he took to other days.
      const [near, coded] = days.length ? await Promise.all([
        db.loadEntriesBetween(days.map(item => item.checkIn).sort()[0]!, days.map(item => item.checkOut).sort().at(-1)!, revision), db.loadEntriesDescribed(calendar.id, reservationMark),
      ]) : [[], []];
      const agenda = [...new Map([...near, ...coded].map(entry => [entry.id, entry])).values()];
      const defaults = calendarDefaults(general, calendar);
      const plan = planDecorations(planChanges(changes, calendar, defaults, agenda, randomUUID), decorations, calendar, defaults, agenda, randomUUID);
      setStep({ at: 'review', plan, problems });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setStep({ at: 'start' });
    }
  };
  const apply = (plan: AgendaPlan) => { applying = applyPlan(plan); };
  const applyPlan = async (plan: AgendaPlan) => {
    setError(undefined);
    const keys = plan.present.map(item => item.key);
    const work = [...plan.create.map(item => ({ key: item.key, run: () => publish(item.entry) })), ...plan.update.map(item => ({ key: item.key, run: () => update(item.entry, item.original) })),
      ...plan.remove.map(item => ({ key: item.key, run: () => remove(item.entry) }))];
    let done = 0;
    try {
      for (const item of work) {
        setStep({ at: 'applying', plan, done });
        await item.run();
        keys.push(item.key);
        done++;
      }
      if (registration) await markMapped(address, source.run, keys);
      setStep({ at: 'finished', created: plan.create.length, adjusted: plan.update.length, removed: plan.remove.length });
    } catch (problem) {
      // What already went in is registered, so it does not come again.
      if (registration && done < work.length && keys.length) await markMapped(address, source.run, keys).catch(() => undefined);
      setError(`${done === work.length ? 'A agenda está certa, mas não consegui avisar o painel. Toque em Confirmar no painel.' : `Apliquei ${done} de ${work.length}.`} ${problem instanceof Error ? problem.message : String(problem)}`);
      setStep({ at: 'review', plan: planLeft(plan, new Set(work.slice(0, done).map(item => item.key))), problems: [] });
    }
  };

  if (saved === undefined) return null;
  const count = step.at === 'review' || step.at === 'applying' ? step.plan.create.length + step.plan.update.length + step.plan.remove.length : 0;
  return <ScrollView contentContainerStyle={s.body}>
    {!writable.length ? <Txt muted>Autorize o envio de eventos para uma agenda do Google em Agendas → Google Agenda.</Txt> :
      <ChoiceField row icon="calendar-outline" label="Agenda do domo" hint="Onde as reservas são criadas" value={domo?.id ?? ''}
        options={writable.map(calendar => ({ id: calendar.id, label: calendar.name }))}
        change={id => { setSaved(id); void saveDomoCalendar(id); }} />}
    <ErrorLabel message={error} />
    {(step.at === 'start' || step.at === 'comparing') && <>
      <Txt muted>{!everything
        ? 'Compara o resultado do painel com esta agenda: cria as novas, ajusta as alteradas, marca as canceladas e exclui as reembolsadas por inteiro. Você vê a lista antes.'
        : 'Compara as reservas e os bloqueios buscados no painel com esta agenda e mostra o que falta, das 14:00 da entrada às 11:00 da saída.'}</Txt>
      <Button title={step.at === 'comparing' ? 'Comparando' : 'Comparar com a agenda'} icon="calendar-outline" busy={step.at === 'comparing'}
        disabled={!domo} onPress={() => step.at === 'start' && domo && void compare(domo)} />
    </>}
    {(step.at === 'review' || step.at === 'applying') && <>
      {!!step.plan.create.length && <Section title={`Vou criar ${step.plan.create.length} em ${domo?.name}`}>
        {step.plan.create.map(item => <Txt key={item.key}>{item.label}</Txt>)}
      </Section>}
      {!!step.plan.update.length && <Section title={`Vou ajustar ${step.plan.update.length}`}>
        {step.plan.update.map(item => <Txt key={item.key}>{item.label}</Txt>)}
      </Section>}
      {!!step.plan.remove.length && <Section title={`Vou excluir ${step.plan.remove.length} de ${domo?.name}`}>
        {step.plan.remove.map(item => <Txt key={item.key}>{item.label}</Txt>)}
        <Txt muted size={13}>O Airbnb devolveu todo o valor ao hóspede. Elas também saem do Google Agenda.</Txt>
      </Section>}
      {!count && <Txt>A agenda já está certa.</Txt>}
      {!!step.plan.present.length && <Section title="Já estavam na agenda">
        {step.plan.present.map(item => <Txt key={item.key} muted>{item.label}</Txt>)}
      </Section>}
      {step.at === 'review' && !!step.problems.length && <Section title="Ficaram de fora">
        {step.problems.map(problem => <Txt key={problem} muted>{problem}</Txt>)}
      </Section>}
      {(!!count || registration && !!step.plan.present.length) && <Button
        title={step.at === 'applying' ? `Aplicando ${step.done + 1} de ${count}` : count ? `Aplicar ${count} na agenda` : 'Confirmar no painel'}
        busy={step.at === 'applying'} onPress={() => step.at === 'review' && apply(step.plan)} />}
    </>}
    {step.at === 'finished' && <Txt>{step.created || step.adjusted || step.removed
      ? `Em ${domo?.name}: ${[step.created && counted(step.created, 'criado', 'criados'), step.adjusted && counted(step.adjusted, 'ajustado', 'ajustados'), step.removed && counted(step.removed, 'excluído', 'excluídos')].filter(Boolean).join(', ')}.`
      : 'A agenda já estava certa.'}{registration ? ' O painel já sabe o que foi registrado.' : ''}</Txt>}
    <View style={{ gap: 8 }}>
      {step.at !== 'applying' && <Button title="Voltar" variant="secondary" onPress={close} />}
    </View>
  </ScrollView>;
}
