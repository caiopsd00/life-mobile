import { defineConfig } from 'vitest/config';

// The tests that open a real database can take some seconds when the computer is busy.
export default defineConfig({ test: { testTimeout: 20_000 } });
