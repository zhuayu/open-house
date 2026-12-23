import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Run against the same Harness sources even before a desktop build exists.
  resolve: {
    alias: [{
      find: /^\.\.\/harness\/(backend-controller|single-instance)\.js$/,
      replacement: resolve(import.meta.dirname, '../../../harness/apps/desktop/src/$1.ts'),
    }],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx,js,mjs,cjs}'],
    testTimeout: 10_000,
  },
});
