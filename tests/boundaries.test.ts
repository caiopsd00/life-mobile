import { globSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { preProcessFile } from 'typescript';
import { expect, it } from 'vitest';

/** Who may import whom: `core/` is what the app, the server and the page share, and knows none of them. */
const mayImport: Record<string, string[]> = { core: [], server: ['core'], web: ['core', 'src', 'assets'], src: ['core', 'modules', 'assets'] };
type Manifest = { dependencies: Record<string, string> };
const manifest = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as Manifest).dependencies;

const imports = globSync('{core,server,web,src}/**/*.{ts,tsx}', { exclude: path => path.includes('dist') }).flatMap(path =>
  preProcessFile(readFileSync(path, 'utf8'), true, true).importedFiles.map(({ fileName: name }) => ({ part: path.split('/')[0], path, name })));

it('o núcleo não conhece o app, o servidor nem a página, e cada lado só usa o núcleo', () => {
  expect(imports.length).toBeGreaterThan(500);
  const wrong = imports.filter(({ part, path, name }) => {
    if (!name.startsWith('.')) return false;
    const [target] = posix.join(posix.dirname(path), name).split('/');
    return target !== part && !mayImport[part].includes(target);
  });
  expect(wrong).toEqual([]);
});

it('o núcleo e o servidor só usam as bibliotecas que declaram, na versão do app', () => {
  const core = manifest('core/package.json');
  const server = manifest('server/package.json');
  const packages = (part: string) => imports.filter(item => item.part === part && !item.name.startsWith('.') && !isBuiltin(item.name));
  const unknown = (part: string, declared: object) => packages(part).filter(({ name }) => !Object.keys(declared).some(item => name === item || name.startsWith(`${item}/`)));
  expect(unknown('core', core)).toEqual([]);
  expect(unknown('server', server)).toEqual([]);
  expect(imports.filter(({ part, name }) => part === 'core' && isBuiltin(name))).toEqual([]);
  expect(manifest('package.json')).toMatchObject({ ...core, ...server });
});
