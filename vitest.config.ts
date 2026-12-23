import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Frontend test config. Backend tests have their own config in backend/vitest.config.mjs.
export default defineConfig({
  // vitest bundles its own vite copy, so the plugin type differs; the plugin works at runtime.
  plugins: [react() as any],
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    exclude: ['node_modules/**', 'backend/**', 'dist/**'],
    testTimeout: 60000,
    setupFiles: ['tests/setup.ts']
  }
});
