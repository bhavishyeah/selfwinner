import { defineConfig } from 'vitest/config';

// Network tests against the dev Supabase project (backend/.env.test).
// Kept out of the default `npm test` run; use `npm run test:supabase-dev`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/supabase-dev/**/*.test.mjs'],
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 120000
  }
});
