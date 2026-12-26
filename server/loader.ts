import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

/** Lets Node run the Life's own code, whose files are imported without their extension. Import it before anything of `core/` that imports another. */
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const base = new URL(specifier, context.parentURL).href;
      for (const ending of ['', '.ts', '/index.ts']) if (/\.[cm]?[jt]s$/.test(base + ending) && existsSync(fileURLToPath(base + ending))) return { url: base + ending, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
