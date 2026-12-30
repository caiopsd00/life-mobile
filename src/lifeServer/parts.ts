import type { Calendar } from '../../core/model';
import { lifePart, type PartSide, restPart, type ServerAccount } from '../../core/protocol/exchangeFormat';
import type { Passing, Phase } from '../../core/protocol/phaseFormat';
import { moment } from './texts';

/** Which agendas can go to the server or come back, in which order, and what the user reads about it. */

/** What this phone knows of the division between it and the server. */
export type LifeParts = {
  calendars: Calendar[]; sides: (PartSide & { known: number })[];
  /** The accounts of Google connected on this phone. */
  connected: string[];
  /** How many changes of this phone did not reach the server, and the ones it did not make. */
  asked: number; refused: { id: number; text: string }[];
  /** How the server is with Google. */
  servers: ServerAccount[];
  /** Who keeps each part for the server, when the two do not have the same Life. */
  apart?: PartSide[];
  /** This phone already went on with a server. */
  met: boolean;
  /** Why the last talk with the server did not go through. */
  problem?: string;
};
export type PartRow = { part: string; name: string; hint: string; there: boolean; can?: 'pass' | 'back' };

const joined = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`;
/** Who keeps a part: an agenda that appeared after all the others is with the ones still to appear. */
function keepers(sides: PartSide[]) {
  const own = new Map(sides.map(({ part, side }) => [part, side]));
  return { named: (part: string) => own.has(part), there: (part: string) => (own.get(part) ?? own.get(restPart)) === 'server' };
}
export const someThere = (sides: PartSide[]) => sides.some(({ side }) => side === 'server');

/** The accounts whose agendas start with the server, which was not allowed to change Google in them yet: until then, those agendas show nowhere. */
export const stillToPermit = ({ connected, sides, servers }: Pick<LifeParts, 'connected' | 'sides' | 'servers'>) =>
  keepers(sides).there(restPart) ? connected.filter(email => !servers.some(account => account.email === email)) : [];

/** Each part in the order the screen shows. Without `passing`, nothing goes to the server for now, and what is there can still come back. */
export function describeParts({ calendars, connected, sides }: Pick<LifeParts, 'calendars' | 'connected' | 'sides'>, passing?: Passing): PartRow[] {
  const { there } = keepers(sides);
  const open = passing && !passing.wait;
  const unconfirmed = (part: string) => sides.some(item => item.part === part && item.side === 'server' && !item.known) ? ['O servidor ainda não confirmou.'] : [];
  const notAllowed = (emails: string[]) => passing ? emails.filter(email => !passing.accounts.includes(email)) : [];
  const permit = (emails: string[]) => `Falta permitir as mudanças do servidor em ${joined(emails)}.`;

  const agendas = [...new Map(calendars.flatMap(calendar => calendar.googleSource ? [[calendar.googleSource, calendar] as const] : []))].map(([part, calendar]): PartRow => {
    // The server reads with one and sends with the other.
    const emails = [...new Set([calendar.googleReadAccount, calendar.googleWriteAccount])].filter(email => email !== undefined);
    const row = { part, name: calendar.name, there: there(part) };
    if (row.there) return { ...row, hint: [...emails, ...unconfirmed(part)].join('\n'), can: 'back' };
    const missing = notAllowed(emails);
    const lacks = !emails.length ? ['Está sem conta do Google neste celular. Conecte em “Agendas” antes.'] : missing.length ? [permit(missing)] : [];
    return { ...row, hint: [...emails, ...lacks].join('\n'), ...(open && !lacks.length ? { can: 'pass' } : {}) };
  });

  const life = { part: lifePart, name: 'Só do Life', there: there(lifePart) };
  const about = 'Despertadores, compromissos e conversas que não são do Google.';
  const last = !agendas.some(row => row.there) && !there(restPart);
  const rest = { part: restPart, name: 'Agendas novas', there: there(restPart) };
  const missing = notAllowed(connected);
  const lacks = !agendas.every(row => row.there) ? ['Só depois de todas as outras.'] : missing.length ? [permit(missing)] : [];
  return [
    life.there ? { ...life, hint: [about, ...unconfirmed(lifePart), ...(last ? [] : ['Volta por último, depois das agendas.'])].join('\n'), ...(last ? { can: 'back' } : {}) }
      : { ...life, hint: `${about}\nVai junto com a primeira agenda.`, ...(open ? { can: 'pass' } : {}) },
    ...agendas,
    rest.there ? { ...rest, hint: ['As que aparecerem depois.', ...unconfirmed(restPart)].join('\n'), can: 'back' }
      : { ...rest, hint: ['As que aparecerem depois.', ...lacks].join('\n'), ...(open && !lacks.length ? { can: 'pass' } : {}) },
  ];
}

/** The server keeps everything: the steps that took it there are behind. */
export const allThere = ({ calendars, connected, sides, apart }: Pick<LifeParts, 'calendars' | 'connected' | 'sides' | 'apart'>) =>
  !apart && describeParts({ calendars, connected, sides }).every(row => row.there);
/** What the user still has to do once everything is there: all of it when something is wrong, or else only a permission that is missing. */
export const stillToDo = ({ state, actions }: Pick<Phase, 'state' | 'actions'>) =>
  actions.filter(({ kind }) => kind === 'open' || kind === 'server' && state === 'failed');

export type Question = { title: string; text: string; confirm: string };
const asToday = 'No celular você continua mudando tudo como hoje.';

export function passQuestion({ part, name }: PartRow, { sides }: Pick<LifeParts, 'sides'>): Question {
  const along = part !== lifePart && !keepers(sides).there(lifePart);
  const what = part === lifePart ? `O servidor passa a guardar os despertadores, compromissos e conversas que não são do Google. ${asToday}`
    : part === restPart ? `As agendas que aparecerem depois já começam no servidor. ${asToday}`
    : `O servidor passa a mandar ao Google as mudanças desta agenda. ${asToday}`;
  return { title: `Passar “${name}” para o servidor?`, confirm: 'Passar', text: [what,
    ...(along ? ['Como é a primeira, vai junto o que é só do Life: despertadores, compromissos e conversas que não são do Google.'] : []),
    ...(along || part === lifePart ? ['Quem toca os despertadores é sempre o celular.'] : []),
    'Antes, guardo uma cópia de segurança.'].join('\n\n') };
}

export function backQuestion({ part, name }: PartRow, { calendars, sides }: Pick<LifeParts, 'calendars' | 'sides'>): Question {
  const { named, there } = keepers(sides);
  const along = part === restPart ? calendars.filter(({ googleSource: id }) => id && !named(id) && there(id)).map(calendar => `“${calendar.name}”`) : [];
  const what = part === lifePart ? 'O celular volta a cuidar dos despertadores, compromissos e conversas que não são do Google. No computador, o Life fica só para ver.'
    : part === restPart ? 'As agendas que aparecerem depois voltam a começar no celular.'
    : 'O celular volta a mandar ao Google as mudanças desta agenda. No computador, ela fica só para ver.';
  return { title: `Trazer “${name}” de volta?`, confirm: 'Trazer de volta', text: [what,
    ...(along.length ? [`${along.length === 1 ? 'Volta' : 'Voltam'} junto ${joined(along)}, que já ${along.length === 1 ? 'começou' : 'começaram'} no servidor.`] : [])].join('\n\n') };
}
export const allBackQuestion: Question = { title: 'Trazer tudo de volta para o celular?', confirm: 'Trazer tudo',
  text: 'O celular volta a cuidar de tudo, com o que você já mudou pelo computador. No computador, o Life fica só para ver.' };

/** `answers`: the server is there, and does not take what this phone tells. */
export const withoutServer = (answers: boolean): Question => ({ title: 'Trazer tudo de volta sem o servidor?', confirm: 'Trazer assim mesmo',
  text: `Faça isto só se ${answers ? 'não der para resolver' : 'o servidor não for voltar'} logo.\n\nO que você mudou no computador e ainda não chegou a este celular fica só lá. O celular volta a cuidar de tudo e lê de novo o Google Agenda.` });

/** `asked`: the changes of this phone the server did not get, which another Life does not have. */
export const bringQuestion = (asked: number, unsent: string | undefined): Question => ({ title: 'Trazer o Life do servidor?', confirm: 'Trazer',
  text: ['O Life do servidor entra no lugar do que está neste celular. O que só existe aqui sai do Life.',
    ...(asked ? [`${asked === 1 ? 'Uma mudança daqui não chegou ao servidor e se perde' : `${asked} mudanças daqui não chegaram ao servidor e se perdem`}.`] : []),
    ...(unsent ? [unsent] : []), 'Antes, guardo no servidor uma cópia de como este celular está agora.'].join('\n\n') });
export const stayQuestion: Question = { title: 'Ficar com o que está neste celular?', confirm: 'Ficar com este',
  text: 'O servidor passa a ter o mesmo que este celular. O que só existe no servidor sai do Life, como as mudanças feitas no computador que não chegaram aqui.\n\nTodas as agendas voltam para o celular. Depois, passe de novo as que quiser.' };

/** The two ways out when the phone and the server do not have the same Life. */
export function apartChoices({ apart = [], sides, met }: Pick<LifeParts, 'apart' | 'sides' | 'met'>) {
  // A server that keeps nothing has no more than this phone.
  const bring = someThere(apart);
  // One that never went on with a server is a new one, or one that starts over. Of any other, the Life here may be the right one.
  return { bring, advised: !bring ? 'stay' as const : met || sides.length ? undefined : 'bring' as const };
}

/** What is said once this phone goes on alone; `lost`: how many changes the server kept that may not have reached Google. */
export const stayedText = (lost: number) => ['O celular cuida de tudo de novo.',
  ...(lost ? [`${lost === 1 ? 'Uma mudança que estava com o servidor pode não ter chegado' : `${lost} mudanças que estavam com o servidor podem não ter chegado`} ao Google. Confira na Agenda.`] : [])].join('\n\n');

/** `stopped`: the server does not take them, and they do not go by themselves. */
export const onTheWay = (asked: number, stopped: boolean) => asked === 1 ? `Uma mudança deste celular ainda não chegou ao servidor${stopped ? ' nem ao Google' : ''}. ${stopped ? 'Ela está guardada aqui.' : 'Ela vai sozinha.'}`
  : `${asked} mudanças deste celular ainda não chegaram ao servidor${stopped ? ' nem ao Google' : ''}. ${stopped ? 'Elas estão guardadas aqui.' : 'Elas vão sozinhas.'}`;
/** What is said over any screen when nothing goes between the two (`why`); nothing while that makes no difference to the user. */
export const standstillText = (why: string, { apart, sides }: Pick<LifeParts, 'apart' | 'sides'>) => !apart && !someThere(sides) ? undefined
  : [why, ...(someThere(sides) ? ['Até lá, o que você muda no celular nas agendas do servidor fica guardado aqui e não vai ao Google.'] : [])].join('\n\n');
export const accountText = ({ syncedAt, problem }: ServerAccount) => [syncedAt ? `Google lido pelo servidor em ${moment(syncedAt)}.` : 'O servidor ainda não leu o Google desta conta.', ...(problem ? [problem] : [])].join('\n');
