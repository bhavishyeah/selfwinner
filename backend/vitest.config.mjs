import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.mjs'],
    // network tests against the dev Supabase project: npm run test:supabase-dev
    exclude: ['**/node_modules/**', 'tests/supabase-dev/**'],
    pool: 'forks',
    fileParallelism: false, // each file starts its own embedded Postgres

    testTimeout: 60000,
    hookTimeout: 180000
  }
});
