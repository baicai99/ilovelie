import typescriptEslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

export default [
  {
    ignores: ['dist/**', 'out/**', 'coverage/**', 'node_modules/**', '**/*.js', '**/*.mjs'],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    plugins: {
      '@typescript-eslint': typescriptEslint,
    },
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      curly: 'error',
      eqeqeq: 'error',
      'no-throw-literal': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      semi: 'error',
    },
  },
  {
    // Hard hexagonal boundary gate: core, parsers, providers, storage MUST NEVER import vscode
    files: [
      'src/core/**/*.ts',
      'src/parsers/**/*.ts',
      'src/providers/**/*.ts',
      'src/storage/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'vscode',
              message:
                'Hexagonal architecture violation: core/parsers/providers/storage must remain 100% vscode-free. Put host bindings in src/vscode/.',
            },
          ],
        },
      ],
    },
  },
];
