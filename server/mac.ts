import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { Mac } from './copies.ts';

const run = promisify(execFile);
const FOLDER = 'Backups/life';
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];

/** Runs on the Mac: checks the file that arrived and only then gives it its name. */
const RECEIVE = `set -eu
cd "$HOME/$1"; new=".chegando-$2"; sum="$3"
[ "$(shasum -a 256 "$new" | cut -d' ' -f1)" = "$sum" ] || { echo "chegou diferente do que saiu" >&2; exit 1; }
test="$(mktemp -d)"; trap 'rm -r "$test"' EXIT
tar -xzf "$new" -C "$test"
[ "$(sqlite3 "$test/$2/life.db" 'PRAGMA integrity_check')" = "ok" ] || { echo "o banco não abre inteiro" >&2; exit 1; }
chmod 600 "$new"; mv "$new" "$2.tar.gz"`;

function script(host: string, text: string, ...values: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('ssh', [...options, host, `/bin/sh -s -- ${values.map(value => `'${value}'`).join(' ')}`], { stdio: ['pipe', 'ignore', 'pipe'], timeout: 600_000 });
    let problem = '';
    child.stderr.on('data', piece => { problem += piece; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(problem.trim() || 'O Mac não respondeu.')));
    child.stdin.end(text);
  });
}

export const macCopies = (host: string): Mac => ({
  ready: () => script(host, 'set -eu\nmkdir -p "$HOME/$1"; chmod 700 "$HOME/$1"', FOLDER),
  async send(file, name, sha256) {
    await run('scp', ['-q', ...options, file, `${host}:${FOLDER}/.chegando-${name}`], { timeout: 1_800_000 });
    await script(host, RECEIVE, FOLDER, name, sha256);
  },
});
