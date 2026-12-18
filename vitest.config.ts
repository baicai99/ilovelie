import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    environment: 'node',
    globals: false,
    coverage: {
      provider: 'v8',
      include: [
        'src/core/**/*.ts',
        'src/parsers/**/*.ts',
        'src/providers/**/*.ts',
        'src/storage/**/*.ts',
      ],
      exclude: ['src/**/types.ts', 'src/**/index.ts', 'src/core/ports/interfaces.ts'],
      reporter: ['text', 'lcov'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 70,
        statements: 80,
      },
    },
  },
});
