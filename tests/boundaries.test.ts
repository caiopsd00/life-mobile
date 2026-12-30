import { globSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

/** Who may import whom: `core/` is what the app, the server and the page share, and knows none of them. */
const mayImport: Record<string, string[]> = { core: [], server: ['core'], web: ['core', 'src', 'assets'], src: ['core', 'modules', 'assets'] };
type Manifest = { dependencies: Record<string, string> };
const manifest = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as Manifest).dependencies;

const all = globSync('{core,server,web,src}/**/*.{ts,tsx}', { exclude: path => path.includes('dist') });
const imports = all.flatMap(path =>
  ts.preProcessFile(readFileSync(path, 'utf8'), true, true).importedFiles.map(({ fileName: name }) => ({ part: path.split('/')[0], path, name })));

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

/** What each file runs of the others: an import only of types leaves nothing in the code, and ties nothing. */
const files = new Set(all);
const runs = new Map([...files].map(path => [path, ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest).statements.flatMap(line => {
  if (!ts.isImportDeclaration(line) && !ts.isExportDeclaration(line) || !line.moduleSpecifier || !ts.isStringLiteral(line.moduleSpecifier)) return [];
  const taken = ts.isImportDeclaration(line) ? line.importClause : line;
  const named = ts.isImportDeclaration(line) ? line.importClause?.namedBindings : line.exportClause;
  const onlyTypes = taken?.isTypeOnly || !(ts.isImportDeclaration(line) && line.importClause?.name) && named && 'elements' in named && named.elements.every(item => ts.isImportSpecifier(item) || ts.isExportSpecifier(item) ? item.isTypeOnly : false);
  const base = posix.join(posix.dirname(path), line.moduleSpecifier.text);
  const target = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(name => files.has(name));
  return !onlyTypes && target ? [target] : [];
})]));

it('nenhum arquivo depende de si mesmo, dando a volta por outros', () => {
  const [clear, circles] = [new Set<string>(), [] as string[][]];
  const follow = (path: string, way: string[]) => {
    if (way.includes(path)) circles.push([...way.slice(way.indexOf(path)), path]);
    if (clear.has(path) || way.includes(path)) return;
    for (const next of runs.get(path) ?? []) follow(next, [...way, path]);
    clear.add(path);
  };
  for (const path of files) follow(path, []);
  expect(circles).toEqual([]);
});

it('só quem já fala com o Google Agenda fala com ele, e o banco só usa as regras, que não falam', () => {
  const talks = /^core\/googleCalendar\/(access|api|eventActions|holdSending|http|itsSide|people|peopleSearch|seriesFirst|sync)\.ts$/;
  const who = [...runs].filter(([path, used]) => !path.startsWith('core/googleCalendar/') && used.some(name => talks.test(name))).map(([path]) => path);
  // Somebody new here writes in his real calendars: it has to be on purpose.
  expect(who.sort()).toEqual([
    'core/airDomo/bookingSync.ts', 'core/assistant/approveAction.ts', 'core/records/recordActions.ts',
    'server/life/actions.ts', 'server/life/brake.ts', 'server/life/life.ts',
    'src/account/googlePhoto.ts', 'src/account/useProfilePhoto.ts', 'src/calendars/GoogleCalendarSync.tsx', 'src/editor/GoogleGuests.tsx',
    'src/lifeServer/exchange.ts', 'src/lifeServer/follow.ts', 'src/lifeServer/passing.ts', 'src/lifeServer/restore.ts', 'src/workspace/useGoogleSync.ts',
  ]);
  const rules = [...runs].filter(([path]) => /^core\/googleCalendar\//.test(path) && !talks.test(path));
  expect(rules.flatMap(([path, used]) => used.filter(name => talks.test(name) || name.startsWith('core/storage/')).map(name => [path, name]))).toEqual([]);
});
