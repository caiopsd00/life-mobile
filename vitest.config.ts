import { defineConfig } from 'vitest/config';

// The tests write the hours as the clock of Brazil shows them, also on a computer in another zone, as the ones of GitHub.
process.env.TZ = 'America/Sao_Paulo';
// The tests that open a real database can take some seconds when the computer is busy.
export default defineConfig({ test: { testTimeout: 20_000 } });
