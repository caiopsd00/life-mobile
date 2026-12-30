import { existsSync, readFileSync } from 'node:fs';
import { compareNow, type Phase } from '../core/protocol/phaseFormat.ts';
import type { SavedCopy } from './copies.ts';
import { replaceFile } from './files.ts';
import type { LifePhase } from './life/life.ts';
import type { MirrorState } from './mirror.ts';
import type { Reading } from './reading.ts';
import { testAgendaNames } from './testAgenda.ts';
import type { WritingTest } from './writingTest.ts';

/** The highest step the user may run. It only goes up by `liberar.ts`, after the data of the step before was checked. */
export function releaseStore(path: string) {
  const isStep = (value: unknown): value is number => Number.isInteger(value) && value as number >= 1 && value as number <= steps.length;
  const read = () => {
    if (!existsSync(path)) return 1;
    const kept = JSON.parse(readFileSync(path, 'utf8')) as { released?: unknown } | null;
    // Anything that is not a step releases nothing: compared with one, it would open them all.
    return isStep(kept?.released) ? kept.released : 1;
  };
  return {
    read,
    save(released: number) {
      if (!isStep(released)) throw new Error(`A fase vai de 1 a ${steps.length}.`);
      replaceFile(path, JSON.stringify({ released }));
    },
  };
}

const steps = [
  { title: 'Cópia de segurança', text: 'Copia tudo o que está no Life para o servidor e para o Mac. Não muda nada no celular nem no Google.' },
  { title: 'Servidor lê o Google', text: 'O servidor só lê o Google Agenda, e eu comparo com o que está no Life. Não escreve nada.' },
  { title: 'Teste de escrita', text: 'O servidor cria, muda e exclui compromissos só em duas agendas de teste, separadas das suas.' },
  { title: 'Life pelo web', text: 'Você abre o Life no computador, só para ver. O celular manda cada mudança na hora para o servidor, e o Google continua com o celular.' },
  { title: 'Editar pelo computador', text: 'O servidor cuida das agendas que você escolher, e você muda tudo também pelo computador. O celular continua fazendo tudo o que faz hoje e tocando os despertadores.' },
];
/** The last step only shows once it is released. */
const shownBefore = 4;

const total = (value: number, one: string, many: string) => `${value.toLocaleString('pt-BR')} ${value === 1 ? one : many}`;

/** How long before Google ends an access the step says so. */
const RENEW_BEFORE = 3 * 24 * 60 * 60_000;
export const moment = (at: number) => new Date(at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function copyNote(copy: SavedCopy) {
  const when = moment(copy.at);
  const held = `${total(copy.counts.entries ?? 0, 'item', 'itens')} em ${total(copy.counts.calendars ?? 0, 'agenda', 'agendas')}`;
  const mac = !copy.mac ? 'Enviando para o Mac.' : 'at' in copy.mac ? 'Também está no Mac.' : 'Falta o Mac: deixe-o ligado, e eu tento de novo sozinho.';
  return `Última cópia em ${when}: ${held}, conferida no servidor. ${mac}`;
}

function readingPhase({ accounts, running, problem, last }: Reading, googleUrl: string): Pick<Phase, 'state' | 'note' | 'actions'> {
  const missing = accounts.filter(account => !account.connected).length;
  if (missing) return { state: 'ready', note: `Falta conectar ${total(missing, 'conta', 'contas')} do Google ao servidor, só para leitura.`, actions: [{ kind: 'open', label: 'Conectar o Google', url: googleUrl }] };
  // Google ends the access by itself while its app is not published; given again before that, the reading does not stop.
  const [end] = accounts.flatMap(({ until }) => until && until - Date.now() < RENEW_BEFORE ? [until] : []).sort((a, b) => a - b);
  const ending = end && `O acesso do Google vence em ${moment(end)}. Renove antes, para a leitura não parar.`;
  const compared = last && `Lido em ${moment(last.at)}: ${total(last.events.same, 'evento igual', 'eventos iguais')} ao celular, ${last.events.explained + last.entries.explained ? `${last.events.explained} mudaram no Google depois da cópia` : 'nenhum mudou depois da cópia'} e ${total(last.agendas.unexplained + last.events.unexplained + last.entries.unexplained, 'diferença', 'diferenças')} para o Claude conferir.`;
  if (running) return { state: 'running', note: 'Lendo o Google e comparando com a última cópia…', actions: [] };
  return { state: problem ? 'failed' : last ? 'checking' : 'ready', note: [problem, compared, ending].filter(Boolean).join(' ') || undefined,
    actions: [{ kind: 'server', label: last ? 'Ler de novo' : 'Ler o Google' }, ...(ending ? [{ kind: 'open' as const, label: 'Renovar o Google', url: googleUrl }] : [])] };
}

/** What the buttons of the third step say, which is how the phone asks for each thing. */
export const testActions = { first: 'Testar a escrita', again: 'Testar de novo', remove: 'Apagar as agendas de teste' };

function writingPhase({ email, allowed, done, problem, last, agenda }: WritingTest, googleUrl: string): Pick<Phase, 'state' | 'note' | 'actions'> {
  if (done !== undefined) return { state: 'running', note: done ? `Testando no Google: ${done}.` : 'Preparando as agendas de teste…', actions: [] };
  const wrong = last?.cases.flatMap(({ name, problem }) => problem ? [`“${name}”`] : []) ?? [];
  const result = last && `Testado em ${moment(last.at)}: ${last.cases.length - wrong.length} de ${last.cases.length} certos.${wrong.length ? ` Não deu certo: ${wrong.join(', ')}. O Claude confere.` : ''}`;
  const actions: Phase['actions'] = !allowed ? [{ kind: 'open', label: 'Autorizar no Google', url: googleUrl }] : [
    { kind: 'server', label: last ? testActions.again : testActions.first, confirm: `O servidor treina só nas agendas “${testAgendaNames.join('” e “')}” do seu Google, e cria a que faltar. As suas outras agendas não são tocadas, e ninguém recebe convite.` },
    ...(agenda ? [{ kind: 'server' as const, label: testActions.remove, confirm: `As agendas “${testAgendaNames.join('” e “')}” saem do seu Google com tudo o que está nelas. As suas outras agendas não mudam.` }] : [])];
  return { state: problem || wrong.length ? 'failed' : last ? 'checking' : 'ready', actions,
    note: [problem, result, !allowed && (!last || agenda) && `Falta autorizar no Google a conta ${email}. Essa permissão só alcança as agendas de teste.`].filter(Boolean).join(' ') || undefined };
}

/** `over`: the next step was released, and the phone tells the server everything there. */
function webPhase({ address, mirror }: { address: string; mirror?: MirrorState }, over: boolean): Pick<Phase, 'state' | 'note' | 'actions'> {
  const open = `No computador, com o Tailscale ligado, abra ${address}`;
  if (over) return { state: 'done', note: open, actions: [] };
  if (!mirror) return { state: 'ready', note: `${open}\nO celular ainda está mandando tudo pela primeira vez. Deixe o Life aberto por um instante.`, actions: [] };
  const { at, check } = mirror;
  const compared = !check ? 'Falta a primeira conferência, que roda sozinha com o Life aberto.'
    : `Conferido em ${moment(check.at)}: ${check.different ? `${total(check.different, 'diferença', 'diferenças')} entre o celular e o servidor, já corrigidas. O Claude vê o motivo.` : `tudo igual em ${total(check.rows, 'registro', 'registros')}.`}`;
  return { state: check?.different ? 'failed' : 'checking', note: `${open}\nCelular em dia em ${moment(at)}. ${compared}`, actions: [{ kind: 'server', label: compareNow }] };
}

/** What the buttons of the last step say. */
export const lifeActions = { compare: compareNow, release: 'Continuar mandando' };

function lifePhase({ authorized, missing, at, check, keeps, stopped, problems, broken }: LifePhase & { authorized: string[]; missing: string[] }, googleUrl: string): Pick<Phase, 'state' | 'note' | 'actions' | 'passing'> {
  if (broken) return { state: 'failed', note: broken, actions: [] };
  const permit = missing.length ? [{ kind: 'open' as const, label: 'Permitir mudanças no Google', url: googleUrl }] : [];
  if (stopped) {
    return { state: 'failed', note: 'O servidor parou de mandar mudanças ao Google, porque eram muitas de uma vez. Confira a sua agenda antes de continuar.',
      actions: [{ kind: 'server', label: lifeActions.release, confirm: 'O servidor volta a mandar ao Google o que está esperando. Só continue se a sua agenda estiver certa.' }] };
  }
  const waiting = missing.length && `Falta permitir as mudanças ${missing.length === 1 ? 'na conta' : 'nas contas'} do Google: ${missing.join(', ')}.`;
  if (!at) return { state: 'ready', note: [waiting, 'O celular ainda está mandando tudo. Deixe o Life aberto por um instante.'].filter(Boolean).join(' '), actions: permit };
  const compared = !check ? 'Falta a primeira conferência, que roda sozinha com o Life aberto.' : `Conferido em ${moment(check.at)}: ${check.different
    ? `${total(check.different, 'diferença', 'diferenças')} entre o celular e o servidor, já corrigidas. O Claude vê o motivo.` : `tudo igual em ${total(check.rows, 'registro', 'registros')}.`}`;
  // The first agenda goes over two databases known to be the same. From then on, each one goes with everything already there.
  const wait = keeps || check && !check.different ? undefined : check ? `A última conferência achou diferenças. Toque em “${lifeActions.compare}” e espere dar tudo igual para passar a primeira agenda.`
    : 'A primeira agenda só passa depois da primeira conferência, que roda sozinha com o Life aberto.';
  // Without a permission that Google ended, what is here can still go back.
  const choose = authorized.length > 0 || keeps;
  return { ...(choose ? { passing: { accounts: authorized, ...(wait ? { wait } : {}) } } : {}), state: problems.length || check?.different ? 'failed' : 'checking', note: [waiting, `Celular em dia em ${moment(at)}. ${compared}`, ...problems].filter(Boolean).join('\n'),
    actions: [...(choose ? [{ kind: 'agendas' as const, label: 'Escolher as agendas' }] : []), ...permit, { kind: 'server', label: lifeActions.compare }] };
}

export function describePhases(released: number, copies: SavedCopy[], reading?: Reading, googleUrl = '', writing?: WritingTest, web?: Parameters<typeof webPhase>[0], life?: Parameters<typeof lifePhase>[0]): Phase[] {
  const last = copies.at(-1);
  return steps.slice(0, Math.max(shownBefore, released)).map(({ title, text }, index): Phase => {
    const id = index + 1;
    if (id === 1) return { id, title, text, state: !last ? 'ready' : released > 1 ? 'done' : 'checking',
      note: last && `${copyNote(last)}${released > 1 ? '' : ' Agora o Claude confere antes de liberar a próxima fase.'}`,
      actions: [{ kind: 'copy', label: last ? 'Copiar de novo' : 'Fazer a cópia' }, ...(last ? [{ kind: 'restore' as const, label: 'Restaurar uma cópia' }] : [])] };
    const phase = released < id ? undefined : id === 2 && reading ? readingPhase(reading, googleUrl) : id === 3 && writing?.email ? writingPhase(writing, googleUrl) : id === 4 && web ? webPhase(web, released > 4) : id === 5 && life ? lifePhase(life, googleUrl) : undefined;
    if (phase) return { id, title, text, ...phase, ...(released > id && phase.state === 'checking' ? { state: 'done' as const } : {}) };
    return { id, title, text, state: 'locked', actions: [],
      note: id <= released ? 'A fase anterior foi conferida. Esta ainda está sendo preparada.' : `Libera depois que a fase ${id - 1} for conferida.` };
  });
}
