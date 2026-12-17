import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@retryline/config': path.join(rootDir, 'packages/config/src/index.ts'),
      '@retryline/shared': path.join(rootDir, 'packages/shared/src/index.ts'),
      '@retryline/db': path.join(rootDir, 'packages/db/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}'],
    passWithNoTests: false,
    fileParallelism: false,
  },
});
