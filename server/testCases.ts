import { isDeepStrictEqual } from 'node:util';
import { DateTime } from 'luxon';
import type { GoogleEvent } from '../core/googleCalendar/types.ts';
import { type TestAgenda, testGuests } from './testAgenda.ts';
import { line, type TestLife, zone } from './testLife.ts';

/** What happens to the Life's requests, and not to the ones that check it: they do not leave, or Google does them and the answer gets lost. */
export type Cut = (how: 'offline' | 'lost', times?: number) => () => void;
/** `told`: what the Life already said was wrong before this case, which is not about it. */
export type Trial = { life: TestLife; google: TestAgenda; agenda: string; other: string; cut: Cut; pause: () => Promise<unknown>; told?: string };

/** Far enough not to be on any screen he uses, nor ring. */
const [from, to] = ['2035-03-01', '2035-05-01'];
const march = (...lines: string[]) => lines.map(text => `2035-03-${text}`);
const at = (day: string, time: string) => ({ dateTime: DateTime.fromISO(`2035-03-${day}T${time}`, { zone }).toISO({ suppressMilliseconds: true })!, timeZone: zone });
/** An event as someone makes it in Google Agenda itself. */
const event = (summary: string, day: string, rule?: string): Partial<GoogleEvent> =>
  ({ summary, start: at(day, '10:00'), end: at(day, '11:00'), ...(rule ? { recurrence: [`RRULE:${rule}`] } : {}) });
const list = (lines: string[]) => lines.length ? lines.join(' | ') : 'nada';
/** How many looks at Google a case takes before it says something is wrong. */
const tries = 12;

async function drawnByGoogle({ google, agenda, other }: Trial) {
  const [begin, end] = [from, to].map(day => DateTime.fromISO(day, { zone }).toISO()!);
  return (await Promise.all([agenda, other].map(id => google.shown(id, begin, end)))).flat().map(({ start, end: until, summary }) => {
    const [first, last] = [start, until].map(when => DateTime.fromISO((when?.dateTime ?? when?.date)!, { zone }));
    return line(first, last, !!start?.date, summary);
  }).sort();
}
const named = (names: string[]) => (text: string) => names.some(name => text.endsWith(` ${name}`));

/**
 * Checks that Google Agenda and the Life show exactly these days of the events with these names, with nothing left to send. Google
 * may take a moment to have in its lists what it has just accepted.
 */
async function agree(trial: Trial, names: string[], expected: string[]) {
  const wanted = [...expected].sort();
  let found = '';
  for (let time = 0; time < tries; time++) {
    if (time) await trial.pause();
    await trial.life.sync();
    const [here, there] = (await Promise.all([trial.life.shows(from, to), drawnByGoogle(trial)])).map(lines => lines.filter(named(names)));
    const said = await trial.life.problem();
    const problem = said !== trial.told && said;
    if (!problem && isDeepStrictEqual(here, wanted) && isDeepStrictEqual(there, wanted)) return;
    found = `Esperado: ${list(wanted)}. No Google: ${list(there)}. No Life: ${list(here)}.${problem ? ` Aviso do Life: ${problem}` : ''}`;
  }
  throw new Error(found);
}
const eventNamed = async ({ google, agenda }: Trial, name: string, where = agenda) => {
  const found = (await google.kept(where)).filter(item => item.status !== 'cancelled' && item.summary === name);
  if (found.length !== 1) throw new Error(`O Google tem ${found.length} eventos “${name}”.`);
  return found[0];
};
/** Checks what else Google keeps in an event. */
async function keeps(trial: Trial, name: string, expected: Partial<GoogleEvent>) {
  const there = await eventNamed(trial, name);
  for (const [field, value] of Object.entries(expected)) {
    const found = there[field as keyof GoogleEvent];
    if (!isDeepStrictEqual(found, value)) throw new Error(`No Google, ${field} de “${name}” é ${JSON.stringify(found)}, e devia ser ${JSON.stringify(value)}.`);
  }
}
/** Checks who is invited to an event, in Google and in the Life; `?` after an optional one. */
async function invited(trial: Trial, name: string, ...expected: string[]) {
  const told = (details: Pick<GoogleEvent, 'attendees'> | undefined) => (details?.attendees ?? []).filter(({ email }) => testGuests.includes(email!)).map(({ email, optional }) => `${email}${optional ? '?' : ''}`).sort();
  const [there, here] = [told(await eventNamed(trial, name)), told((await trial.life.find(name)).googleDetails)];
  if (!isDeepStrictEqual(there, expected) || !isDeepStrictEqual(here, expected)) throw new Error(`Convidados de “${name}”: esperado ${list(expected)}; no Google, ${list(there)}; no Life, ${list(here)}.`);
}
/** Makes events in Google Agenda and waits for the Life to have them. */
async function inGoogle(trial: Trial, expected: string[], ...events: Partial<GoogleEvent>[]) {
  for (const item of events) await trial.google.put(trial.agenda, item);
  await agree(trial, events.map(item => item.summary!), expected);
}
const popup = (minutes: number) => ({ useDefault: false, overrides: [{ method: 'popup', minutes }] });
const daily = (name: string, ...days: string[]) => march(...days.map(day => `${day} 10:00–11:00 ${name}`));

/** What the user does in the Life, each on events of its own. The names are for him. */
export const testCases: { name: string; run: (trial: Trial) => Promise<void> }[] = [
  { name: 'Criar um compromisso', async run(trial) {
    await trial.life.publish(trial.life.draft({ title: 'Dentista', startDay: '2035-03-05', startTime: '09:00', endTime: '10:30', location: 'Rua das Flores, 10', description: 'Levar exames\nEm jejum',
      color: '#46d6db', mode: 'notification', offsets: [30], busy: false, visibility: 'private' }));
    await agree(trial, ['Dentista'], march('05 09:00–10:30 Dentista'));
    await keeps(trial, 'Dentista', { location: 'Rua das Flores, 10', description: 'Levar exames\nEm jejum', colorId: '7', transparency: 'transparent', visibility: 'private', reminders: popup(30) });
  } },
  { name: 'Mudar nome, hora, local e lembrete', async run(trial) {
    await inGoogle(trial, daily('Consulta', '06'), { ...event('Consulta', '06'), location: 'Clínica', description: 'Levar carteirinha', colorId: '5', reminders: popup(10) });
    await trial.life.edit('Consulta', { title: 'Consulta da Ana', startTime: '14:00', endTime: '15:00', location: 'Hospital', offsets: [60] });
    await agree(trial, ['Consulta', 'Consulta da Ana'], march('06 14:00–15:00 Consulta da Ana'));
    await keeps(trial, 'Consulta da Ana', { location: 'Hospital', description: 'Levar carteirinha', colorId: '5', reminders: popup(60) });
  } },
  { name: 'Dia inteiro que ganha hora, e o contrário', async run(trial) {
    await trial.life.publish(trial.life.draft({ title: 'Viagem', startDay: '2035-03-07', endDay: '2035-03-09', allDay: true }));
    await agree(trial, ['Viagem'], march('07 até 09 Viagem'));
    await trial.life.edit('Viagem', { allDay: false, endDay: '2035-03-07', startTime: '08:00', endTime: '09:00' });
    await agree(trial, ['Viagem'], march('07 08:00–09:00 Viagem'));
    await trial.life.edit('Viagem', { allDay: true, endDay: '2035-03-08' });
    await agree(trial, ['Viagem'], march('07 até 08 Viagem'));
  } },
  { name: 'Compromisso que passa da meia-noite', async run(trial) {
    await trial.life.publish(trial.life.draft({ title: 'Festa', startDay: '2035-03-09', endDay: '2035-03-10', startTime: '22:00', endTime: '01:30' }));
    await agree(trial, ['Festa'], march('09 22:00–01:30 Festa'));
  } },
  { name: 'Criar com videochamada', async run(trial) {
    if (!trial.life.agenda.googleMeetSupported) throw new Error('O Google não oferece videochamada na agenda de teste.');
    await trial.life.publish(trial.life.draft({ title: 'Conversa', startDay: '2035-03-08' }), true);
    await agree(trial, ['Conversa'], daily('Conversa', '08'));
    for (let time = 0; !(await trial.life.find('Conversa')).meeting; time++) {
      if (time === tries) throw new Error('O link da videochamada não chegou ao Life.');
      await trial.pause();
      await trial.life.sync();
    }
    const { hangoutLink } = await eventNamed(trial, 'Conversa');
    if ((await trial.life.find('Conversa')).meeting !== hangoutLink) throw new Error('O link da videochamada no Life é diferente do link do Google.');
  } },
  { name: 'Excluir um compromisso', async run(trial) {
    await inGoogle(trial, daily('Boleto', '12'), event('Boleto', '12'));
    await trial.life.remove('Boleto');
    await agree(trial, ['Boleto'], []);
  } },
  { name: 'Desfazer uma mudança', async run(trial) {
    await inGoogle(trial, daily('Almoço', '13'), { ...event('Almoço', '13'), location: 'Restaurante', colorId: '9', reminders: popup(15) });
    const undo = await trial.life.edit('Almoço', { title: 'Jantar', startTime: '20:00', endTime: '21:00', location: '', offsets: [45] });
    await agree(trial, ['Almoço', 'Jantar'], march('13 20:00–21:00 Jantar'));
    await keeps(trial, 'Jantar', { reminders: popup(45) });
    await undo();
    await agree(trial, ['Almoço', 'Jantar'], daily('Almoço', '13'));
    await keeps(trial, 'Almoço', { location: 'Restaurante', colorId: '9', reminders: popup(15) });
  } },
  { name: 'Duplicar um compromisso', async run(trial) {
    await inGoogle(trial, daily('Aula', '14'), { ...event('Aula', '14'), location: 'Sala 3' });
    await trial.life.publish(await trial.life.copy('Aula', { title: 'Aula extra', startDay: '2035-03-15', endDay: '2035-03-15' }));
    await agree(trial, ['Aula', 'Aula extra'], [...daily('Aula', '14'), ...daily('Aula extra', '15')]);
    await keeps(trial, 'Aula extra', { location: 'Sala 3' });
  } },
  { name: 'Criar uma série', async run(trial) {
    await trial.life.publish(trial.life.draft({ title: 'Natação', startDay: '2035-03-05', frequency: 'weekly', weekdays: [1, 3], until: '2035-03-21' }));
    await agree(trial, ['Natação'], daily('Natação', '05', '07', '12', '14', '19', '21'));
  } },
  { name: 'Mudar só um dia da série', async run(trial) {
    await inGoogle(trial, daily('Treino', '05', '06', '07', '08'), event('Treino', '05', 'FREQ=DAILY;COUNT=4'));
    await trial.life.change('Treino', '2035-03-07', 'this', { title: 'Treino leve', startTime: '18:00', endTime: '19:00' });
    await agree(trial, ['Treino', 'Treino leve'], [...daily('Treino', '05', '06', '08'), ...march('07 18:00–19:00 Treino leve')]);
    await trial.life.edit('Treino leve', { startTime: '19:00', endTime: '20:00' });
    await agree(trial, ['Treino', 'Treino leve'], [...daily('Treino', '05', '06', '08'), ...march('07 19:00–20:00 Treino leve')]);
  } },
  { name: 'Excluir só um dia da série', async run(trial) {
    await inGoogle(trial, daily('Remédio', '05', '06', '07', '08'), event('Remédio', '05', 'FREQ=DAILY;COUNT=4'));
    await trial.life.change('Remédio', '2035-03-06', 'this');
    await agree(trial, ['Remédio'], daily('Remédio', '05', '07', '08'));
  } },
  { name: 'Mudar deste dia em diante', async run(trial) {
    await inGoogle(trial, daily('Corrida', '05', '06', '07', '08', '09'), event('Corrida', '05', 'FREQ=DAILY;COUNT=5'));
    await trial.life.change('Corrida', '2035-03-06', 'this');
    await trial.life.change('Corrida', '2035-03-08', 'following', { title: 'Corrida longa', startTime: '06:00', endTime: '08:00' });
    await agree(trial, ['Corrida', 'Corrida longa'], [...daily('Corrida', '05', '07'), ...march('08 06:00–08:00 Corrida longa', '09 06:00–08:00 Corrida longa')]);
  } },
  { name: 'Mudar a hora da série inteira, com um dia mudado à parte', async run(trial) {
    await inGoogle(trial, daily('Ioga', '05', '06', '07', '08'), event('Ioga', '05', 'FREQ=DAILY;COUNT=4'));
    await trial.life.change('Ioga', '2035-03-07', 'this', { title: 'Ioga no parque', startTime: '17:00', endTime: '18:00' });
    await agree(trial, ['Ioga', 'Ioga no parque'], [...daily('Ioga', '05', '06', '08'), ...march('07 17:00–18:00 Ioga no parque')]);
    // Google starts over the day that was changed on its own, and the Life says so before moving.
    await trial.life.drag('Ioga', '2035-03-05', 60);
    await agree(trial, ['Ioga', 'Ioga no parque'], march(...['05', '06', '07', '08'].map(day => `${day} 11:00–12:00 Ioga`)));
  } },
  { name: 'Mudar a série de dia da semana', async run(trial) {
    await inGoogle(trial, daily('Coral', '05', '12', '19'), event('Coral', '05', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'));
    await trial.life.drag('Coral', '2035-03-05', 24 * 60);
    await agree(trial, ['Coral'], daily('Coral', '06', '13', '20'));
  } },
  { name: 'Encerrar a série', async run(trial) {
    await inGoogle(trial, daily('Curso', '05', '06', '07', '08', '09'), event('Curso', '05', 'FREQ=DAILY;COUNT=5'));
    // A day changed on its own after the end has to go with it.
    await trial.life.change('Curso', '2035-03-09', 'this', { title: 'Curso, prova' });
    await agree(trial, ['Curso', 'Curso, prova'], [...daily('Curso', '05', '06', '07', '08'), ...daily('Curso, prova', '09')]);
    await trial.life.change('Curso', '2035-03-07', 'following');
    await agree(trial, ['Curso', 'Curso, prova'], daily('Curso', '05', '06'));
  } },
  { name: 'Desfazer numa série', async run(trial) {
    await inGoogle(trial, daily('Leitura', '05', '06', '07', '08'), event('Leitura', '05', 'FREQ=DAILY;COUNT=4'));
    const { etag } = await eventNamed(trial, 'Leitura');
    const undo = await trial.life.change('Leitura', '2035-03-07', 'following', { title: 'Escrita' }, true);
    if (!undo) throw new Error('O Life não ofereceu o Desfazer.');
    if (await undo() !== 'undone') throw new Error('O Life não conseguiu desfazer.');
    await agree(trial, ['Leitura', 'Escrita'], daily('Leitura', '05', '06', '07', '08'));
    await keeps(trial, 'Leitura', { etag });
  } },
  { name: 'Levar ao Google uma série que só existia no Life', async run(trial) {
    await trial.life.keepHere(trial.life.draft({ title: 'Plantas', startDay: '2035-03-05', frequency: 'daily', until: '2035-03-09' }));
    await trial.life.change('Plantas', '2035-03-06', 'this');
    await trial.life.change('Plantas', '2035-03-08', 'this', { title: 'Plantas e horta', startTime: '16:00', endTime: '17:00' });
    await trial.life.publishSeries('Plantas', '2035-03-05');
    await agree(trial, ['Plantas', 'Plantas e horta'], [...daily('Plantas', '05', '07', '09'), ...march('08 16:00–17:00 Plantas e horta')]);
  } },
  { name: 'Mudança no Google e no Life ao mesmo tempo', async run(trial) {
    await inGoogle(trial, daily('Reunião', '16'), event('Reunião', '16'));
    const online = trial.cut('offline');
    await trial.life.edit('Reunião', { title: 'Reunião geral' });
    await trial.life.sync();
    const { id } = await eventNamed(trial, 'Reunião');
    await trial.google.change(trial.agenda, id, { start: at('16', '15:00'), end: at('16', '16:00'), location: 'Sala 2' });
    online();
    await agree(trial, ['Reunião', 'Reunião geral'], march('16 15:00–16:00 Reunião geral'));
    await keeps(trial, 'Reunião geral', { location: 'Sala 2' });
  } },
  { name: 'Internet que cai no meio', async run(trial) {
    await inGoogle(trial, daily('Mercado', '17', '18', '19'), event('Mercado', '17', 'FREQ=DAILY;COUNT=3'));
    const online = trial.cut('offline');
    await trial.life.change('Mercado', '2035-03-18', 'following', { title: 'Feira' });
    await trial.life.publish(trial.life.draft({ title: 'Padaria', startDay: '2035-03-17' }));
    await trial.life.sync();
    const here = (await trial.life.shows(from, to)).filter(named(['Mercado', 'Feira', 'Padaria']));
    const expected = [...daily('Mercado', '17'), ...daily('Feira', '18', '19'), ...daily('Padaria', '17')];
    if (!isDeepStrictEqual(here, [...expected].sort())) throw new Error(`Sem internet, o Life mostrou: ${list(here)}.`);
    online();
    await agree(trial, ['Mercado', 'Feira', 'Padaria'], expected);
  } },
  { name: 'Resposta do Google que se perde no caminho', async run(trial) {
    // Google has it, but the Life does not know: sent again, it cannot be there twice.
    trial.cut('lost', 1);
    await trial.life.publish(trial.life.draft({ title: 'Banco', startDay: '2035-03-20' }));
    await agree(trial, ['Banco'], daily('Banco', '20'));
    await eventNamed(trial, 'Banco');
    trial.cut('lost', 1);
    await trial.life.edit('Banco', { startTime: '13:00', endTime: '14:00' });
    await agree(trial, ['Banco'], march('20 13:00–14:00 Banco'));
  } },
  { name: 'Descrição formatada no Google Agenda', async run(trial) {
    const description = 'Levar:<br><ul><li><b>Rede</b></li><li><a href="https://exemplo.com/mapa">mapa</a></li></ul>';
    await inGoogle(trial, daily('Praia', '22'), { ...event('Praia', '22'), description });
    const kept = (await eventNamed(trial, 'Praia')).description;
    const shown = (await trial.life.find('Praia')).description;
    if (shown !== 'Levar:\n• Rede\n• mapa (https://exemplo.com/mapa)') throw new Error(`O Life mostrou a descrição assim: ${JSON.stringify(shown)}.`);
    await trial.life.edit('Praia', { title: 'Praia com a turma' });
    await agree(trial, ['Praia', 'Praia com a turma'], daily('Praia com a turma', '22'));
    await keeps(trial, 'Praia com a turma', { description: kept });
  } },
  { name: 'Convidar, trocar os convidados e excluir', async run(trial) {
    const [ana, bruno, carla] = testGuests;
    // Google has the invitation, but the Life does not know: sent again, nobody is invited twice.
    trial.cut('lost', 1);
    await trial.life.publish(trial.life.draft({ title: 'Churrasco', startDay: '2035-03-23', guests: `${ana}, ${bruno}`, optionalGuests: [bruno] }));
    await agree(trial, ['Churrasco'], daily('Churrasco', '23'));
    await invited(trial, 'Churrasco', ana, `${bruno}?`);
    await trial.life.edit('Churrasco', { googleGuests: `${ana}, ${carla}`, optionalGuests: [ana], googleNotify: false });
    await agree(trial, ['Churrasco'], daily('Churrasco', '23'));
    await invited(trial, 'Churrasco', `${ana}?`, carla);
    await trial.life.edit('Churrasco', { startTime: '12:00', endTime: '15:00', googleNotify: false });
    await agree(trial, ['Churrasco'], march('23 12:00–15:00 Churrasco'));
    await invited(trial, 'Churrasco', `${ana}?`, carla);
    await trial.life.remove('Churrasco');
    await agree(trial, ['Churrasco'], []);
  } },
  { name: 'Levar um compromisso para outra agenda e trazer de volta', async run(trial) {
    await inGoogle(trial, daily('Oficina', '24'), { ...event('Oficina', '24'), location: 'Garagem', reminders: popup(20) });
    await trial.life.move('Oficina', trial.life.other.id);
    await agree(trial, ['Oficina'], daily('Oficina', '24'));
    const { location, reminders } = await eventNamed(trial, 'Oficina', trial.other);
    if (location !== 'Garagem' || !isDeepStrictEqual(reminders, popup(20))) throw new Error('O compromisso chegou diferente à outra agenda.');
    // Google moves it, but the answer gets lost: it is in one place only, and the Life finds out which.
    trial.cut('lost', 1);
    await trial.life.move('Oficina', trial.life.agenda.id);
    await agree(trial, ['Oficina'], daily('Oficina', '24'));
    await eventNamed(trial, 'Oficina');
    if ((await trial.life.find('Oficina')).calendarId !== trial.life.agenda.id) throw new Error('O Life não trouxe o compromisso de volta.');
  } },
  { name: 'Levar para outra agenda uma série com um dia mudado', async run(trial) {
    await inGoogle(trial, daily('Francês', '26', '27', '28'), event('Francês', '26', 'FREQ=DAILY;COUNT=3'));
    await trial.life.change('Francês', '2035-03-27', 'this', { title: 'Francês, prova', startTime: '16:00', endTime: '17:00' });
    const days = [...daily('Francês', '26', '28'), ...march('27 16:00–17:00 Francês, prova')];
    await agree(trial, ['Francês', 'Francês, prova'], days);
    for (const [home, id] of [[trial.life.other.id, trial.other], [trial.life.agenda.id, trial.agenda]]) {
      await trial.life.move('Francês', home);
      await agree(trial, ['Francês', 'Francês, prova'], days);
      await eventNamed(trial, 'Francês', id);
      for (const title of ['Francês', 'Francês, prova']) if ((await trial.life.find(title)).calendarId !== home) throw new Error(`“${title}” não foi junto para a outra agenda.`);
    }
  } },
  { name: 'Ler a agenda inteira de novo', async run(trial) {
    const before = await trial.life.shows(from, to);
    await trial.life.readAgain();
    const [after, there] = await Promise.all([trial.life.shows(from, to), drawnByGoogle(trial)]);
    const differs = (lines: string[]) => [...before.filter(text => !lines.includes(text)), ...lines.filter(text => !before.includes(text))];
    if (!isDeepStrictEqual(after, before)) throw new Error(`Mudou ao ler de novo: ${list(differs(after))}.`);
    if (!isDeepStrictEqual(there, before)) throw new Error(`O Google mostra diferente do Life: ${list(differs(there))}.`);
  } },
];
