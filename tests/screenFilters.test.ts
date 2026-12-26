import { expect, it } from 'vitest';
import { defaultScreenFilter, filterGroups, screenCalendars, screenSelection } from '../core/settings/displaySettings';
import { type Calendar, calendarGroup, calendarNotifies } from '../core/model';

const agenda = (id: string, data: Partial<Calendar> = {}): Calendar => ({ id, name: id, color: '#cae211', mode: 'silent', visible: true, ...data });
const account = 'eu@example.com';
const google = (id: string, googleSource: string, data: Partial<Calendar> = {}) => agenda(id, { googleSource, googleReadAccount: account, ...data });
const calendars = [
  agenda('local'), agenda('arquivo', { imported: true }),
  google('principal', 'Eu@example.com'),
  google('trabalho', 'eu@corp.example.com', { googlePrimaryAccount: 'eu@corp.example.com' }),
  // Uma conta conectada só para leitura continua dona da agenda.
  google('familia', 'familia@group.calendar.google.com', { googleEditor: true, googleWritable: false }),
  google('colega', 'colega@corp.example.com', { googleEditor: true }),
  google('feriados', 'pt.brazilian#holiday@group.v.calendar.google.com'),
  google('assinada', 'time@group.calendar.google.com', { googleEditor: false }),
  google('sala', 'sala@resource.calendar.google.com'),
];
const mine = ['local', 'arquivo', 'principal', 'trabalho', 'familia'];
const shown = (...args: Parameters<typeof screenCalendars>) => screenCalendars(...args).filter(item => item.visible).map(item => item.id);

it('separa as agendas em minhas, contatos e outras', () => {
  expect(calendars.map(item => calendarGroup(item))).toEqual([...mine.map(() => 'mine'), 'contacts', 'others', 'others', 'others']);
});

it('só as agendas de contatos vêm sem notificações, e a escolha da pessoa vale mais', () => {
  const silent = (notify?: boolean) => calendars.map(item => ({ ...item, notify })).filter(item => !calendarNotifies(item)).map(item => item.id);
  expect(silent()).toEqual(['colega']);
  expect(silent(true)).toEqual([]);
  expect(silent(false)).toHaveLength(calendars.length);
});

it('mostra todos os grupos na Agenda e só as minhas agendas no Cronograma', () => {
  const filter = { ...defaultScreenFilter, hiddenCalendars: ['local', 'sala'], selection: { alarm: true, inPerson: true, unassigned: true } };
  expect(shown('agenda', calendars, filter)).toEqual(calendars.map(item => item.id).filter(id => id !== 'local' && id !== 'sala'));
  expect(shown('timeline', calendars, filter)).toEqual(mine.slice(1));
  expect(screenSelection('agenda', filter)).toEqual(filter.selection);
  expect(screenSelection('timeline', filter)).toEqual({ alarm: false, inPerson: false, unassigned: true });
});

it('não esconde em Despertadores o que toca nas agendas sem opção, enquanto alguma das minhas aparece', () => {
  const rest = ['colega', 'feriados', 'assinada', 'sala'];
  expect(shown('alarms', calendars, { ...defaultScreenFilter, hiddenCalendars: [...mine.slice(1), 'colega'] })).toEqual(['local', ...rest]);
  expect(shown('alarms', calendars, { ...defaultScreenFilter, hiddenCalendars: mine })).toEqual([]);
});

it('põe a agenda do Airbnb num grupo próprio, separado das minhas, em toda tela', () => {
  const groups = (screen: Parameters<typeof filterGroups>[0], airbnb?: string) =>
    Object.fromEntries(filterGroups(screen, calendars, airbnb).map(({ id, calendars: members }) => [id, members.map(item => item.id)]));
  expect(groups('agenda', 'familia')).toEqual({ mine: ['local', 'arquivo', 'principal', 'trabalho'], airbnb: ['familia'], contacts: ['colega'], others: ['feriados', 'assinada', 'sala'] });
  expect(groups('timeline', 'familia')).toEqual({ mine: ['local', 'arquivo', 'principal', 'trabalho'], airbnb: ['familia'], contacts: [], others: [] });
  expect(groups('alarms').airbnb).toEqual([]);
});
