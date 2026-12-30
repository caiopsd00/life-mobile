import { build } from 'vite';
import { expect, it } from 'vitest';
import { googleActions, storageActions } from '../core/protocol/pageActions';

/** Builds a page with only this, with the parts of the Life's page in place of the ones of the phone. */
const pageWith = (code: string) => build({
  configFile: 'web/vite.config.ts', logLevel: 'silent',
  build: { write: false, rolldownOptions: { input: 'web/so-isto.ts' } },
  plugins: [{ name: 'so-isto', enforce: 'pre', resolveId: id => id.endsWith('so-isto.ts') ? `${process.cwd()}/web/so-isto.ts` : undefined, load: id => id.endsWith('so-isto.ts') ? code : undefined }],
});
const using = (names: readonly string[], from: string) => `import { ${names.join(', ')} } from '${from}'; console.log(${names.join(', ')});`;

it('a página não é montada se uma tela usa o que ninguém preparou para o computador, e diz o que é', async () => {
  // Both exist on the phone, and the page has nothing in their place.
  await expect(pageWith(using(['connectGoogleAccount'], '../core/storage'))).rejects.toThrow('connectGoogleAccount');
  await expect(pageWith("import * as db from '../core/storage'; db.connectGoogleAccount();")).rejects.toThrow('connectGoogleAccount');
  await expect(pageWith(using(['disconnectGoogle'], '../core/googleCalendar/sync'))).rejects.toThrow('disconnectGoogle');
  // What the server does for the page, the page knows how to ask; `letGo` goes inside `holdSending`.
  await pageWith(using(storageActions, '../core/storage'));
  await pageWith(using(googleActions.filter(name => name !== 'letGo'), '../core/googleCalendar/sync'));
}, 60_000);
