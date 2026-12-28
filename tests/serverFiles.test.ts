import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { checksLog } from '../server/checks';
import { replaceFile } from '../server/files';

vi.mock('node:fs', { spy: true });

it('no servidor, um arquivo só toma o lugar do antigo depois de chegar ao disco', () => {
  const folder = fs.mkdtempSync(join(tmpdir(), 'life-arquivo-'));
  const path = join(folder, 'estado.json');
  try {
    replaceFile(path, 'antes');
    vi.clearAllMocks();
    replaceFile(path, 'depois');
    expect(fs.readFileSync(path, 'utf8')).toBe('depois');
    expect(fs.statSync(path).mode & 0o777).toBe(0o600);
    // The content goes to the disk before the change of place, and the change of place after it.
    const [[write], [content, place], [rename]] = [fs.writeFileSync, fs.fsyncSync, fs.renameSync].map(made => vi.mocked(made).mock.invocationCallOrder);
    expect(write).toBeLessThan(content);
    expect(content).toBeLessThan(rename);
    expect(rename).toBeLessThan(place);
  } finally { fs.rmSync(folder, { recursive: true }); }
  // One way only of doing it: in the publication, what changes place is a link.
  const others = fs.globSync('server/**/*.ts').filter(file => /\.novo/.test(fs.readFileSync(file, 'utf8')));
  expect(others.sort()).toEqual(['server/files.ts', 'server/publicar.ts']);
});

it('cada conferência fica na sua linha e chega ao disco, também depois de uma cortada numa queda de energia', () => {
  const folder = fs.mkdtempSync(join(tmpdir(), 'life-arquivo-'));
  const path = join(folder, 'conferencias.log');
  try {
    fs.writeFileSync(path, '2026-12-27 12:00 regis');
    const note = checksLog(folder, () => undefined);
    vi.clearAllMocks();
    for (const day of [28, 29]) note({ at: Date.parse(`2026-12-${day}T12:00-03:00`), rows: 1, different: 0 });
    expect(fs.fsyncSync).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(path, 'utf8')).toBe('2026-12-27 12:00 regis\n2026-12-28 12:00 registros=1 diferenças=0\n2026-12-29 12:00 registros=1 diferenças=0\n');
  } finally { fs.rmSync(folder, { recursive: true }); }
});
