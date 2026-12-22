import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Phase } from '../src/lifeServer/phaseFormat.ts';
import type { SavedCopy } from './copies.ts';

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

function copyNote(copy: SavedCopy) {
  const when = new Date(copy.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const held = `${total(copy.counts.entries ?? 0, 'item', 'itens')} em ${total(copy.counts.calendars ?? 0, 'agenda', 'agendas')}`;
  const mac = !copy.mac ? 'Enviando para o Mac.' : 'at' in copy.mac ? 'Também está no Mac.' : 'Falta o Mac: deixe-o ligado, e eu tento de novo sozinho.';
  return `Última cópia em ${when}: ${held}, conferida no servidor. ${mac}`;
}

export function describePhases(released: number, copies: SavedCopy[]): Phase[] {
  const last = copies.at(-1);
  return steps.map(({ title, text }, index): Phase => {
    const id = index + 1;
    if (id === 1) return { id, title, text, state: !last ? 'ready' : released > 1 ? 'done' : 'checking',
      note: last && `${copyNote(last)}${released > 1 ? '' : ' Agora o Claude confere antes de liberar a próxima fase.'}`,
      actions: [{ kind: 'copy', label: last ? 'Copiar de novo' : 'Fazer a cópia' }] };
    return { id, title, text, state: 'locked', actions: [],
      note: id <= released ? 'A fase anterior foi conferida. Esta ainda está sendo preparada.' : `Libera depois que a fase ${id - 1} for conferida.` };
  });
}
