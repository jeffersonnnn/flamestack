import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    // Renderer and browser tracer tests need a DOM; everything else runs in Node
    // so AsyncLocalStorage behaves exactly as it does in production.
    environmentMatchGlobs: [
      ['src/render/**', 'jsdom'],
      ['src/tracer/browser/**', 'jsdom'],
    ],
    globals: false,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/index.ts'],
    },
  },
});
