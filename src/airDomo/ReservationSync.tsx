import { type RefObject, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { device } from '../../core/device';
import { requireAgendaRead } from '../../core/googleCalendar/sync';
import type { Calendar, CreationDefaults, Entry } from '../../core/model';
import { calendarDefaults } from '../../core/settings/creationDefaults';
import { errorMessage } from '../../core/shared/text';
import * as db from '../../core/storage';
import { Button, ChoiceField, ErrorLabel, RadioRow, s, Section, Txt } from '../ui';
import { readDomoCalendar, saveDomoCalendar } from './addressStore';
import { type AgendaSource, markMapped, readRun } from '../../core/airDomo/panelApi';
import { type AgendaPlan, askDecorationMoves, bookingsAsChanges, decorationMove, domoCalendar, openChoices, type PanelBookings, type PanelRegistration, planChanges, planDecorations, planLeft, type Question, reservationMark, withAnswers, writableCalendars } from '../../core/airDomo/reservations';

type Step = { at: 'start' } | { at: 'comparing' } | { at: 'review'; plan: AgendaPlan; problems: string[] }
  | { at: 'applying'; plan: AgendaPlan; done: number } | { at: 'finished'; created: number; adjusted: number; removed: number };

/** A list still being applied after its screen was left: the next comparison waits for it, or what is on the way would come twice. */
let applying: Promise<void> = Promise.resolve();

type DecorationMove = { key: string; title: string; from: string; to: string; undo: () => Promise<void> };

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Takes a panel result to the domo's agenda: what "Reservas para a agenda" found, or the changes "Registrar não
 * mapeadas" left ready. Nothing changes before the user confirms the list; the registration learns what went in.
 */
export function ReservationSync({ address, source, calendars, general, publish, update, remove, close, back }: {
  address: string; source: AgendaSource; calendars: Calendar[]; general: CreationDefaults;
  publish: (entry: Entry) => Promise<void>; update: (entry: Entry, original: Entry) => Promise<() => Promise<void>>; remove: (entry: Entry) => Promise<void>; close: () => void;
  /** The phone's back button, which waits while the list is applied, as the button of the screen does. */
  back: RefObject<(() => void) | null>;
}) {
  const [saved, setSaved] = useState<string>();
  const [step, setStep] = useState<Step>({ at: 'start' });
  /** What he chose in each question of the list. */
  const [answers, setAnswers] = useState<Record<string, string>>({});
  /** The decorations this list took to another day, with the way back. */
  const [moves, setMoves] = useState<DecorationMove[]>([]);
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
      const plan = askDecorationMoves(planDecorations(planChanges(changes, calendar, defaults, agenda, device.newId), decorations, calendar, defaults, agenda, device.newId),
        changes, calendar, agenda);
      setAnswers({});
      setMoves([]);
      setStep({ at: 'review', plan, problems });
    } catch (problem) {
      setError(errorMessage(problem, 'Não consegui comparar com a agenda.'));
      setStep({ at: 'start' });
    }
  };
  const apply = (plan: AgendaPlan) => { applying = applyPlan(plan); };
  const applyPlan = async (plan: AgendaPlan) => {
    setError(undefined);
    const keys = plan.present.map(item => item.key);
    const work = [...plan.create.map(item => ({ key: item.key, run: () => publish(item.entry) })), ...plan.update.map(item => ({ key: item.key, run: async () => {
      const undo = await update(item.entry, item.original);
      const move = decorationMove(item);
      if (move) setMoves(current => [...current, { ...move, key: item.key, title: item.entry.title, undo }]);
    } })),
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
      setError(`${done === work.length ? 'A agenda está certa, mas não consegui avisar o painel. Toque em Confirmar no painel.' : `Apliquei ${done} de ${work.length}.`} ${errorMessage(problem, 'Não consegui concluir.')}`);
      setStep({ at: 'review', plan: planLeft(plan, new Set(work.slice(0, done).map(item => item.key))), problems: [] });
    }
  };

  if (saved === undefined) return null;
  const plan = step.at === 'review' ? withAnswers(step.plan, answers) : step.at === 'applying' ? step.plan : undefined;
  const count = plan ? plan.create.length + plan.update.length + plan.remove.length : 0;
  const open = plan?.ask.length ?? 0;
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
    {plan && <>
      {step.at === 'review' && step.plan.ask.map(question => <QuestionCard key={question.key} question={question} choices={openChoices(question, answers)} answer={answers[question.key]}
        choose={id => setAnswers(current => ({ ...current, [question.key]: id }))} />)}
      {!!plan.create.length && <Section title={`Vou criar ${plan.create.length} em ${domo?.name}`}>
        {plan.create.map(item => <Txt key={item.key}>{item.label}</Txt>)}
      </Section>}
      {!!plan.update.length && <Section title={`Vou ajustar ${plan.update.length}`}>
        {plan.update.map(item => <Txt key={item.key}>{item.label}</Txt>)}
      </Section>}
      {!!plan.remove.length && <Section title={`Vou excluir ${plan.remove.length} de ${domo?.name}`}>
        {plan.remove.map(item => <Txt key={item.key}>{item.label}</Txt>)}
        <Txt muted size={13}>O Airbnb devolveu todo o valor ao hóspede. Elas também saem do Google Agenda.</Txt>
      </Section>}
      {!count && !open && <Txt>A agenda já está certa.</Txt>}
      {!!plan.present.length && <Section title="Já estavam na agenda">
        {plan.present.map(item => <Txt key={item.key} muted>{item.label}</Txt>)}
      </Section>}
      {step.at === 'review' && !!step.problems.length && <Section title="Ficaram de fora">
        {step.problems.map(problem => <Txt key={problem} muted>{problem}</Txt>)}
      </Section>}
      {(!!open || !!count || registration && !!plan.present.length) && <Button
        title={step.at === 'applying' ? `Aplicando ${step.done + 1} de ${count}` : open ? open === 1 ? 'Falta 1 resposta' : `Faltam ${open} respostas` : count ? `Aplicar ${count} na agenda` : 'Confirmar no painel'}
        busy={step.at === 'applying'} disabled={!!open} onPress={() => step.at === 'review' && apply(plan)} />}
    </>}
    {step.at === 'finished' && <Txt>{step.created || step.adjusted || step.removed
      ? `Em ${domo?.name}: ${[step.created && counted(step.created, 'criado', 'criados'), step.adjusted && counted(step.adjusted, 'ajustado', 'ajustados'), step.removed && counted(step.removed, 'excluído', 'excluídos')].filter(Boolean).join(', ')}.`
      : 'A agenda já estava certa.'}{registration ? ' O painel já sabe o que foi registrado.' : ''}</Txt>}
    {moves.map(move => <MovedDecoration key={move.key} move={move} applying={busy} />)}
    <View style={{ gap: 8 }}>
      {step.at !== 'applying' && <Button title="Voltar" variant="secondary" onPress={close} />}
    </View>
  </ScrollView>;
}

function QuestionCard({ question: { label, about }, choices, answer, choose }: {
  question: Question; choices: Question['choices']; answer?: string; choose: (id: string) => void;
}) {
  return <Section title={label}>
    <View style={{ gap: 4 }}>{about.map(line => <Txt key={line} muted>{line}</Txt>)}</View>
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      {choices.map(choice => <RadioRow key={choice.id} label={choice.label} selected={choice.id === answer} choose={() => choose(choice.id)} />)}
    </View>
  </Section>;
}

function MovedDecoration({ move: { title, from, to, undo }, applying }: { move: DecorationMove; applying: boolean }) {
  const [state, setState] = useState<'moved' | 'undoing' | 'undone' | 'failed'>('moved');
  const back = () => { setState('undoing'); void undo().then(() => setState('undone'), () => setState('failed')); };
  return <Section title={title}>
    <Txt>{state === 'undone' ? `Desfeito: voltou para ${from}.` : `Foi de ${from} para ${to}.`}</Txt>
    <ErrorLabel message={state === 'failed' ? 'Não consegui desfazer. Confira a decoração na agenda.' : undefined} />
    {state !== 'undone' && <Button title="Desfazer" icon="arrow-undo-outline" variant="secondary" busy={state === 'undoing'} disabled={applying} onPress={back} />}
  </Section>;
}
