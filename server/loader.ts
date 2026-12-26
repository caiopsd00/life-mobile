import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * Lets the server run the Life's own code: the app's files are imported without their extension, and the parts of the
 * phone have a replacement in `phone/`. Import it before anything of `src/`.
 */
const phone = new Map([['expo', 'expo.ts'], ['expo-sqlite', 'sqlite.ts'], ['expo-file-system', 'files.ts'], ['expo-crypto', 'crypto.ts'], ['expo-secure-store', 'secureStore.ts']]);
registerHooks({
  resolve(specifier, context, next) {
    const replaced = phone.get(specifier);
    if (replaced) return { url: new URL(`./phone/${replaced}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const base = new URL(specifier, context.parentURL).href;
      for (const ending of ['', '.ts', '/index.ts']) if (/\.[cm]?[jt]s$/.test(base + ending) && existsSync(fileURLToPath(base + ending))) return { url: base + ending, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
