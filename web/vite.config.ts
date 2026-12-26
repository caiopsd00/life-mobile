import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const storage = resolve(here, '../core/storage/index.ts');
/** What the screens import that only exists on the phone, and what takes its place in a browser. */
const replaced: Record<string, string> = {
  'react-native': 'reactNative.ts', 'react-native-safe-area-context': 'safeArea.ts', '@expo/vector-icons/Ionicons': 'Ionicons.tsx',
  expo: 'expo.ts',
};

/** The Life's own screens, with the parts of the phone replaced and the database asked to the server. */
const life = (): Plugin => ({
  name: 'life',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    // The replacement of `react-native` is the one file that reaches the real one.
    if (replaced[source] && !importer?.startsWith(resolve(here, 'phone'))) return resolve(here, 'phone', replaced[source]);
    if (!source.startsWith('.') || !importer) return;
    const found = await this.resolve(source, importer, { ...options, skipSelf: true });
    return found?.id === storage ? resolve(here, 'storage.ts') : found;
  },
  /** What the phone's database can do and the page cannot, such as saving: the screens may name it, and calling it fails. */
  transform(code, id) {
    if (id !== resolve(here, 'storage.ts')) return;
    const named = [...readFileSync(storage, 'utf8').matchAll(/export \{([^}]*)\}/g)].flatMap(([, names]) => names.split(',').map(name => name.trim())).filter(name => /^\w+$/.test(name));
    const missing = named.filter(name => !new RegExp(`export (?:async )?(?:const|function) ${name}\\b`).test(code));
    return { code: `${code}\nconst unavailable = () => { throw new Error('Por enquanto, mudanças só pelo celular.'); };\nexport { ${missing.map(name => `unavailable as ${name}`).join(', ')} };`, map: null };
  },
  /** The page has no database: one that got in would only fail in the browser. */
  generateBundle(_, bundle) {
    const kept = Object.values(bundle).flatMap(part => part.type === 'chunk' ? Object.keys(part.modules) : []).filter(id => id.startsWith(dirname(storage)));
    if (kept.length) this.error(`A página levaria o banco do celular: ${kept.join(', ')}`);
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
