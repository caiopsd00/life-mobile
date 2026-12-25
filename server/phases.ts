import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Phase } from '../src/lifeServer/phaseFormat.ts';
import type { SavedCopy } from './copies.ts';
import type { Reading } from './reading.ts';

/** The highest step the user may run. It only goes up by `liberar.ts`, after the data of the step before was checked. */
export function releaseStore(path: string) {
  const read = () => {
    if (!existsSync(path)) return 1;
    const { released } = JSON.parse(readFileSync(path, 'utf8')) as { released: number };
    return released;
  };
  return {
    read,
    save(released: number) {
      if (!Number.isInteger(released) || released < 1 || released > 4) throw new Error('A fase vai de 1 a 4.');
      writeFileSync(`${path}.novo`, JSON.stringify({ released }), { mode: 0o600 });
      renameSync(`${path}.novo`, path);
    },
  };
}

const steps = [
  { title: 'Cópia de segurança', text: 'Copia tudo o que está no Life para o servidor e para o Mac. Não muda nada no celular nem no Google.' },
  { title: 'Servidor lê o Google', text: 'O servidor só lê o Google Agenda, e eu comparo com o que está no Life. Não escreve nada.' },
  { title: 'Teste de escrita', text: 'O servidor escreve só numa agenda de teste, separada das suas.' },
  { title: 'Life pelo web', text: 'O servidor assume o envio ao Google no lugar do celular. Dá para voltar atrás.' },
];

const total = (value: number, one: string, many: string) => `${value.toLocaleString('pt-BR')} ${value === 1 ? one : many}`;

const moment = (at: number) => new Date(at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function copyNote(copy: SavedCopy) {
  const when = moment(copy.at);
  const held = `${total(copy.counts.entries ?? 0, 'item', 'itens')} em ${total(copy.counts.calendars ?? 0, 'agenda', 'agendas')}`;
  const mac = !copy.mac ? 'Enviando para o Mac.' : 'at' in copy.mac ? 'Também está no Mac.' : 'Falta o Mac: deixe-o ligado, e eu tento de novo sozinho.';
  return `Última cópia em ${when}: ${held}, conferida no servidor. ${mac}`;
}

function readingPhase({ accounts, running, problem, last }: Reading, googleUrl: string): Pick<Phase, 'state' | 'note' | 'actions'> {
  const missing = accounts.filter(account => !account.connected).length;
  if (missing) return { state: 'ready', note: `Falta conectar ${total(missing, 'conta', 'contas')} do Google ao servidor, só para leitura.`, actions: [{ kind: 'open', label: 'Conectar o Google', url: googleUrl }] };
  const compared = last && `Lido em ${moment(last.at)}: ${total(last.events.same, 'evento igual', 'eventos iguais')} ao celular, ${last.events.explained + last.entries.explained ? `${last.events.explained} mudaram no Google depois da cópia` : 'nenhum mudou depois da cópia'} e ${total(last.agendas.unexplained + last.events.unexplained + last.entries.unexplained, 'diferença', 'diferenças')} para o Claude conferir.`;
  if (running) return { state: 'running', note: 'Lendo o Google e comparando com a última cópia…', actions: [] };
  return { state: problem ? 'failed' : last ? 'checking' : 'ready', note: [problem, compared].filter(Boolean).join(' ') || undefined, actions: [{ kind: 'server', label: last ? 'Ler de novo' : 'Ler o Google' }] };
}

export function describePhases(released: number, copies: SavedCopy[], reading?: Reading, googleUrl = ''): Phase[] {
  const last = copies.at(-1);
  return steps.map(({ title, text }, index): Phase => {
    const id = index + 1;
    if (id === 1) return { id, title, text, state: !last ? 'ready' : released > 1 ? 'done' : 'checking',
      note: last && `${copyNote(last)}${released > 1 ? '' : ' Agora o Claude confere antes de liberar a próxima fase.'}`,
      actions: [{ kind: 'copy', label: last ? 'Copiar de novo' : 'Fazer a cópia' }, ...(last ? [{ kind: 'restore' as const, label: 'Restaurar uma cópia' }] : [])] };
    if (id === 2 && released >= 2 && reading) {
      const phase = readingPhase(reading, googleUrl);
      return { id, title, text, ...phase, ...(released > 2 && phase.state === 'checking' ? { state: 'done' as const } : {}) };
    }
    return { id, title, text, state: 'locked', actions: [],
      note: id <= released ? 'A fase anterior foi conferida. Esta ainda está sendo preparada.' : `Libera depois que a fase ${id - 1} for conferida.` };
  });
}
