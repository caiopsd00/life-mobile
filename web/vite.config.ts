import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const core = (path: string) => resolve(here, '../core', path);
const engine = (name: string) => core(`googleCalendar/${name}.ts`);
/** What in the Life's rules reaches the database or Google, and what asks the server for it in the page. */
const asked = new Map([[core('storage/index.ts'), 'storage.ts'], ...['sync', 'eventActions', 'seriesFirst', 'peopleSearch'].map(name => [engine(name), 'google.ts'] as const)]
  .map(([path, inPage]) => [path, resolve(here, inPage)]));
/** What of the screens is done with the phone, and how it is done in a browser. */
const instead = new Map([['assistant/attachments', 'attachments.ts'], ['ui/lifeIcon', 'phone/lifeIcon.ts']].map(([name, inPage]) => [resolve(here, `../src/${name}.ts`), resolve(here, inPage)]));
/** One of these in the page would only fail in the browser. */
const neverHere = (id: string) => id.startsWith(core('storage/')) || [...asked.keys(), ...instead.keys(), ...['api', 'http', 'access', 'people'].map(engine)].includes(id);
const words = (names: string) => names.split(',').map(name => name.trim()).filter(name => /^\w+$/.test(name));
/** The names a file gives to the others. */
const namesIn = (code: string) => [...code.matchAll(/^export (?:(?:async )?(?:const|function|class) (\w+)|(?:const )?\{([^}]*)\})/gm)].flatMap(([, one, several]) => one ? [one] : words(several));
/** What the screens import that only exists on the phone, and what takes its place in a browser. */
const replaced: Record<string, string> = {
  'react-native': 'reactNative.ts', 'react-native-safe-area-context': 'safeArea.ts', '@expo/vector-icons/Ionicons': 'Ionicons.tsx',
  expo: 'expo.ts',
};

/** The Life's own screens, with the parts of the phone replaced and what they save asked of the server. */
const life = (): Plugin => ({
  name: 'life',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    // The replacement of `react-native` is the one file that reaches the real one.
    if (replaced[source] && !importer?.startsWith(resolve(here, 'phone'))) return resolve(here, 'phone', replaced[source]);
    if (!source.startsWith('.') || !importer) return;
    const found = await this.resolve(source, importer, { ...options, skipSelf: true });
    return found && (asked.get(found.id) ?? instead.get(found.id)) || found;
  },
  /** What can only be done on the phone: the screens may name it, and asking for it fails. */
  transform(code, id) {
    const places = [...asked].filter(([, inPage]) => inPage === id).map(([path]) => path);
    if (!places.length) return;
    const given = namesIn(code);
    const missing = places.flatMap(path => namesIn(readFileSync(path, 'utf8'))).filter(name => !given.includes(name));
    return { code: `${code}\nconst unavailable = async () => { throw new Error('Por enquanto, isto só dá para fazer pelo celular.'); };\nexport { ${missing.map(name => `unavailable as ${name}`).join(', ')} };`, map: null };
  },
  generateBundle(_, bundle) {
    const kept = Object.values(bundle).flatMap(part => part.type === 'chunk' ? Object.keys(part.modules) : []).filter(neverHere);
    if (kept.length) this.error(`A página levaria o banco ou o Google do celular: ${kept.join(', ')}`);
  },
});

export default defineConfig({
  root: here,
  base: '/',
  plugins: [life()],
  define: { __DEV__: 'false', 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  resolve: { extensions: ['.tsx', '.ts', '.js', '.json'] },
  build: { outDir: resolve(here, 'dist'), emptyOutDir: existsSync(resolve(here, 'dist')), target: 'es2023', assetsInlineLimit: 0 },
});
