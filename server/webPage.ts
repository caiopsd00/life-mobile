import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ttf': 'font/ttf' };
/** The page only talks to this server and runs only what came from it; the guests' photos come from Google. */
const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://*.googleusercontent.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** The files of the Life's page, as `npm run web` leaves them in `folder`. Only what was there when the server started is given. */
export function webPage(folder: string) {
  const files = new Map(existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter(file => file.isFile()).map(file => {
    const path = join(file.parentPath, file.name);
    const name = `/${relative(folder, path).replaceAll('\\', '/')}`;
    const type = types[extname(path)];
    if (!type) throw new Error(`Não sei servir ${name}.`);
    // The names inside `assets` change with their content; the page itself is asked for each time.
    return [name === '/index.html' ? '/' : name, { bytes: readFileSync(path), headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy,
      'Cache-Control': name.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'no-store' } }] as const;
  }) : []);
  return (path: string) => files.get(path);
}
export type WebPage = ReturnType<typeof webPage>;
