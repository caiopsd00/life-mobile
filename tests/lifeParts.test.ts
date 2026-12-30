import { expect, it } from 'vitest';
import type { Calendar } from '../core/model';
import type { PartSide } from '../core/protocol/exchangeFormat';
import { describePhases } from '../server/phases';
import { allThere, apartChoices, backQuestion, bringQuestion, describeParts, onTheWay, passQuestion, standstillText, stayedText, stillToDo, stillToPermit } from '../src/lifeServer/parts';

const [mine, work] = ['eu@exemplo.com', 'trabalho@exemplo.com'];
const agenda = (name: string, more: Partial<Calendar> = {}): Calendar => ({ id: `c-${name}`, name, color: '', mode: 'silent', visible: true, googleSource: name, googleReadAccount: mine, googleWriteAccount: mine, ...more });
const calendars = [agenda('Pessoal'), agenda('Reuniões', { googleReadAccount: work, googleWriteAccount: work }), { ...agenda('Da casa'), googleSource: undefined }];
const there = (...parts: string[]) => parts.map(part => ({ part, side: 'server' as const, epoch: 1, known: 1 }));
const describe = (sides: (PartSide & { known: number })[], passing: Parameters<typeof describeParts>[1] = { accounts: [mine, work] }, all = calendars) =>
  describeParts({ calendars: all, connected: [mine, work], sides }, passing);
const can = (...given: Parameters<typeof describe>) => describe(...given).map(({ name, there, can }) => `${name}: ${there ? 'servidor' : 'celular'}${can ? `, ${can}` : ''}`);
const hint = (name: string, ...given: Parameters<typeof describe>) => describe(...given).find(row => row.name === name)!.hint;

it('passa uma agenda por vez, só com permissão, e deixa as novas para depois de todas e o que é só do Life para voltar por último', () => {
  expect(can([])).toEqual(['Só do Life: celular, pass', 'Pessoal: celular, pass', 'Reuniões: celular, pass', 'Agendas novas: celular']);
  expect(can([], { accounts: [mine, work], wait: 'Espere.' })).toEqual(['Só do Life: celular', 'Pessoal: celular', 'Reuniões: celular', 'Agendas novas: celular']);
  expect(can(there('life', 'Pessoal'), { accounts: [mine] })).toEqual(['Só do Life: servidor', 'Pessoal: servidor, back', 'Reuniões: celular', 'Agendas novas: celular']);
  expect(hint('Reuniões', there('life', 'Pessoal'), { accounts: [mine] })).toBe(`${work}\nFalta permitir as mudanças do servidor em ${work}.`);
  expect(can(there('life', 'Pessoal', 'Reuniões'))).toEqual(['Só do Life: servidor', 'Pessoal: servidor, back', 'Reuniões: servidor, back', 'Agendas novas: celular, pass']);
  // Read by one account and written by another, the server needs both.
  const shared = [agenda('Pessoal', { googleReadAccount: work })];
  expect(can([], { accounts: [mine] }, shared)[1]).toBe('Pessoal: celular');
  expect(hint('Solta', [], undefined, [agenda('Solta', { googleReadAccount: undefined, googleWriteAccount: undefined })])).toContain('sem conta do Google');
  // The permission ended, or the server stopped: what is there can still come back.
  expect(describeParts({ calendars, connected: [mine], sides: there('life', 'Pessoal') }).map(row => row.can)).toEqual([undefined, 'back', undefined, undefined]);
});

it('conta como do servidor a agenda que apareceu depois de todas, e não se prende a uma que saiu do Life', () => {
  const sides = there('life', 'Pessoal', '*', 'Excluída');
  expect(can(sides)).toEqual(['Só do Life: servidor', 'Pessoal: servidor, back', 'Reuniões: servidor, back', 'Agendas novas: servidor, back']);
  const servers = [{ email: mine, syncedAt: null, problem: null }];
  expect([sides, there('life', 'Pessoal')].map(sides => stillToPermit({ connected: [mine, work], sides, servers }))).toEqual([[work], []]);
  const rest = describe(sides).at(-1)!;
  expect(backQuestion(rest, { calendars, sides }).text).toContain('Volta junto “Reuniões”');
  expect(can([...there('life', 'Excluída'), { part: 'Pessoal', side: 'phone', epoch: 2, known: 1 }])[0]).toBe('Só do Life: servidor, back');
});

it('diz antes o que muda: a primeira agenda leva junto o que é só do Life', () => {
  const [life, first] = describe([]);
  expect(passQuestion(first, { sides: [] }).text).toMatch(/passa a mandar ao Google as mudanças desta agenda.*vai junto o que é só do Life.*cópia de segurança/s);
  expect(passQuestion(first, { sides: there('life') }).text).not.toContain('vai junto');
  expect(passQuestion(life, { sides: [] }).text).toContain('Quem toca os despertadores é sempre o celular');
  expect(bringQuestion(2, undefined).text).toContain('2 mudanças daqui não chegaram ao servidor e se perdem.');
  expect(stayedText(1)).toContain('pode não ter chegado ao Google');
  expect(stayedText(0)).toBe('O celular cuida de tudo de novo.');
});

it('com os dois diferentes, só oferece o Life do servidor quando ele tem um, e só aconselha quando dá para saber', () => {
  expect(apartChoices({ apart: there('life'), sides: [], met: false })).toEqual({ bring: true, advised: 'bring' });
  // Another Life of the same phone took its place there: this one may be the right one.
  expect(apartChoices({ apart: there('life'), sides: [], met: true })).toEqual({ bring: true, advised: undefined });
  expect(apartChoices({ apart: there('life'), sides: there('life'), met: true })).toEqual({ bring: true, advised: undefined });
  expect(apartChoices({ apart: [], sides: there('life'), met: true })).toEqual({ bring: false, advised: 'stay' });
});

it('com a conversa parada, avisa sobre as outras telas só quando isso muda algo, e não promete que vai sozinho', () => {
  const why = 'Atualize o servidor.';
  expect(standstillText(why, { sides: [] })).toBeUndefined();
  expect(standstillText(why, { sides: there('life') })).toMatch(/^Atualize o servidor\.\n\n.*não vai ao Google/s);
  // A new phone still sends to Google everything it has.
  expect(standstillText(why, { sides: [], apart: there('life') })).toBe(why);
  expect(onTheWay(1, false)).toContain('vai sozinha');
  expect(onTheWay(2, true)).toBe('2 mudanças deste celular ainda não chegaram ao servidor nem ao Google. Elas estão guardadas aqui.');
});

it('a quinta fase conta quem já deu permissão, e segura a primeira agenda até a conferência dar tudo igual', () => {
  const check = (different: number) => ({ at: 1, rows: 10, different, samples: [] });
  const step = (life: Partial<Parameters<typeof describePhases>[6]>) => describePhases(5, [], undefined, '', undefined, undefined, { at: 1, keeps: false, stopped: false, problems: [], authorized: [mine], missing: [work], ...life })[4];
  expect(step({}).passing).toEqual({ accounts: [mine], wait: expect.stringContaining('primeira conferência') });
  expect(step({ check: check(2) }).passing?.wait).toContain('achou diferenças');
  expect(step({ check: check(0) }).passing).toEqual({ accounts: [mine] });
  // With something there already, a difference that was found does not hold the next ones.
  expect(step({ check: check(2), keeps: true, authorized: [] })).toMatchObject({ passing: { accounts: [] }, actions: [{ kind: 'agendas' }, { kind: 'open' }, { kind: 'server' }] });
  expect(step({ check: check(0), authorized: [] }).passing).toBeUndefined();
  // The phone no longer tells the step before how it is.
  const before = (released: number) => describePhases(released, [], undefined, '', undefined, { address: 'https://life.teste' })[3];
  expect(before(4).note).toContain('pela primeira vez');
  expect(before(5)).toMatchObject({ state: 'done', note: 'No computador, com o Tailscale ligado, abra https://life.teste', actions: [] });
  // Not released, nothing of it is told.
  expect(describePhases(4, [])).toHaveLength(4);
  expect(JSON.stringify(describePhases(4, []))).not.toContain('passing');
});

it('com tudo no servidor, a tela só pede o que falta: uma permissão, ou o que resolve um problema', () => {
  const all = there('life', 'Pessoal', 'Reuniões', '*');
  const given = { calendars, connected: [mine, work] };
  expect(allThere({ ...given, sides: all })).toBe(true);
  expect(allThere({ ...given, sides: all, apart: all })).toBe(false);
  // One brought back, or the new ones still here: the steps are there to take it again.
  expect(allThere({ ...given, sides: all.map(side => side.part === 'Pessoal' ? { ...side, side: 'phone' as const } : side) })).toBe(false);
  expect(allThere({ ...given, sides: there('life', 'Pessoal', 'Reuniões') })).toBe(false);
  const left = (life: Partial<Parameters<typeof describePhases>[6]>) => stillToDo(describePhases(5, [], undefined, '', undefined, undefined,
    { at: 1, keeps: true, stopped: false, problems: [], authorized: [mine], missing: [], check: { at: 1, rows: 10, different: 0, samples: [] }, ...life })[4]).map(({ label }) => label);
  expect(left({})).toEqual([]);
  expect(left({ missing: [work] })).toEqual(['Permitir mudanças no Google']);
  expect(left({ check: { at: 1, rows: 10, different: 2, samples: [] } })).toEqual(['Conferir agora']);
  expect(left({ stopped: true })).toEqual(['Continuar mandando']);
});
