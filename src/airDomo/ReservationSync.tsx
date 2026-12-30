import { type RefObject, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { type AgendaHands, applyBookings, compareBookings, registers } from '../../core/airDomo/bookingSync';
import type { AgendaSource } from '../../core/airDomo/panelApi';
import { type AgendaPlan, decorationMove, domoCalendar, openChoices, type Question, withAnswers, writableCalendars } from '../../core/airDomo/reservations';
import type { Calendar, CreationDefaults } from '../../core/model';
import { errorMessage } from '../../core/shared/text';
import { Button, ChoiceField, ErrorLabel, RadioRow, s, Section, Txt } from '../ui';
import { readDomoCalendar, saveDomoCalendar } from './addressStore';

type Step = { at: 'start' } | { at: 'comparing' } | { at: 'review'; plan: AgendaPlan; problems: string[] }
  | { at: 'applying'; plan: AgendaPlan; done: number } | { at: 'finished'; created: number; adjusted: number; removed: number };

type DecorationMove = { key: string; title: string; from: string; to: string; undo: () => Promise<void> };

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Takes a panel result to the domo's agenda: what "Reservas para a agenda" found, or the changes "Registrar não
 * mapeadas" left ready. Nothing changes before the user confirms the list; the registration learns what went in.
 */
export function ReservationSync({ address, source, calendars, chosen, general, publish, update, remove, close, back }: {
  address: string; source: AgendaSource; calendars: Calendar[]; general: CreationDefaults;
  /** The domo's agenda, on the computer: it is chosen on the phone. */
  chosen?: Calendar;
  close: () => void;
  /** The phone's back button, which waits while the list is applied, as the button of the screen does. */
  back: RefObject<(() => void) | null>;
} & AgendaHands) {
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
  const domo = chosen ?? domoCalendar(calendars, saved ?? '');
  const writable = writableCalendars(calendars);
  const registration = registers(source);
  const everything = source.stage === 'sync';

  const compare = async (calendar: Calendar) => {
    setError(undefined);
    setStep({ at: 'comparing' });
    try {
      const { plan, problems } = await compareBookings({ address, source, calendar, general });
      setAnswers({});
      setMoves([]);
      setStep({ at: 'review', plan, problems });
    } catch (problem) {
      setError(errorMessage(problem, 'Não consegui comparar com a agenda.'));
      setStep({ at: 'start' });
    }
  };
  const apply = async (review: Step, plan: AgendaPlan, calendar: Calendar) => {
    setError(undefined);
    setStep({ at: 'applying', plan, done: 0 });
    try {
      const applied = await applyBookings({ address, source, calendar, general }, plan, answers, { publish, update, remove }, {
        done: done => setStep({ at: 'applying', plan, done }),
        adjusted: (item, undo) => {
          const move = decorationMove(item);
          if (move) setMoves(current => [...current, { ...move, key: item.key, title: item.entry.title, undo }]);
        },
      });
      if (applied.how === 'done') setStep({ at: 'finished', created: plan.create.length, adjusted: plan.update.length, removed: plan.remove.length });
      else if (applied.how === 'stopped') { setError(applied.problem); setStep({ at: 'review', plan: applied.plan, problems: [] }); }
      else { setError('A agenda ou o painel mudou depois da comparação. Nada foi feito. Confira a lista de agora.'); setStep({ at: 'review', ...applied.compared }); }
    } catch (problem) {
      setError(`Nada foi feito. ${errorMessage(problem, 'Não consegui comparar com a agenda.')}`);
      setStep(review);
    }
  };

  if (saved === undefined) return null;
  const plan = step.at === 'review' ? withAnswers(step.plan, answers) : step.at === 'applying' ? step.plan : undefined;
  const count = plan ? plan.create.length + plan.update.length + plan.remove.length : 0;
  const open = plan?.ask.length ?? 0;
  return <ScrollView contentContainerStyle={s.body}>
    {chosen ? <Txt muted>{`Agenda do domo: ${chosen.name}. Ela é escolhida no celular.`}</Txt> : !writable.length ? <Txt muted>Autorize o envio de eventos para uma agenda do Google em Agendas → Google Agenda.</Txt> :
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
        busy={step.at === 'applying'} disabled={!!open} onPress={() => step.at === 'review' && domo && void apply(step, plan, domo)} />}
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
