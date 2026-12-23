// Owns static style checks; it must never initialize product applications.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tsImport } from 'tsx/esm/api';
import tseslint from 'typescript-eslint';

const { default: standards } = await tsImport(
  './tooling/code-standards.ts',
  import.meta.url,
);

const ROOT = dirname(fileURLToPath(import.meta.url));

const ONE_DECLARATION = {
  selector: 'VariableDeclaration[declarations.length>1]',
  message: 'Use one declaration per const or let.',
};
const UNLIMITED_WAIT = {
  selector:
    "WhileStatement:not(:has(CallExpression[callee.property.name='now'], Property[key.name='signal'])) > :matches(ExpressionStatement, BlockStatement[body.length=1]) AwaitExpression > CallExpression[callee.name=/^(delay|sleep|setTimeout|setImmediate)$/]",
  message:
    'Give the wait a limit that fails with a message (cliE2eUntil in tests/support/cli-e2e-wait.ts), so that it cannot hang.',
};

export default [
  {
    ignores: [
      '**/node_modules/**',
      '.local/**',
      'evidence/**',
      'lab/evidence/**',
      '**/dist/**',
      'coverage/**',
      'design/boardui/preview/.next/**',
      'apps/docs/.next/**',
      'apps/docs/out/**',
      'apps/docs/.source/**',
      'apps/docs/next-env.d.ts',
      'apps/explorer/.next/**',
      'apps/explorer/public/r/**',
      'apps/explorer/.open-next/**',
      'apps/explorer/.wrangler/**',
      'apps/explorer/next-env.d.ts',
    ],
  },
  {
    files: [
      'apps/**/*.ts',
      'apps/**/*.tsx',
      'packages/**/*.ts',
      'lab/**/*.ts',
      'tests/**/*.ts',
      'tooling/**/*.ts',
      'scripts/**/*.ts',
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: [
          './tsconfig.json',
          './tsconfig.tests.json',
          './apps/desktop/tsconfig.renderer.json',
          './apps/docs/tsconfig.json',
          './apps/explorer/tsconfig.json',
        ],
        tsconfigRootDir: ROOT,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, gyblos: standards },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      'gyblos/no-new-comments': 'error',
      'gyblos/no-process-globals': 'error',
      'gyblos/import-extensions': 'error',
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        {
          assertionStyle: 'as',
          objectLiteralTypeAssertions: 'never',
          arrayLiteralTypeAssertions: 'allow',
        },
      ],
      'max-lines': ['warn', { max: 400 }],
      'max-lines-per-function': [
        'warn',
        { max: 80, skipBlankLines: true, skipComments: true },
      ],
      'no-restricted-syntax': ['error', ONE_DECLARATION],
      'no-magic-numbers': [
        'warn',
        {
          ignore: [-1, 0, 1, 2, '-1n', '0n', '1n', '2n'],
          ignoreArrayIndexes: true,
          ignoreDefaultValues: true,
          detectObjects: false,
          enforceConst: true,
        },
      ],
    },
  },
  {
    files: ['apps/**/*.ts', 'apps/**/*.tsx', 'packages/**/*.ts', 'lab/**/*.ts'],
    rules: {
      'gyblos/package-boundaries': 'error',
      'gyblos/structure': 'warn',
    },
  },
  // Numeric definitions and independent expected fixtures are the canonical source.
  {
    files: [
      'packages/config/**/*.ts',
      '**/constants.ts',
      'tests/**/*.ts',
      'packages/*/test/**/*.ts',
      '**/*.test.ts',
    ],
    rules: { 'no-magic-numbers': 'off' },
  },
  // Test cases and lab scripts may be long; product and tooling keep the function-length warning.
  {
    files: ['tests/**/*.ts', 'lab/**/*.ts', 'packages/*/test/**/*.ts'],
    rules: {
      'max-lines-per-function': 'off',
      'no-restricted-syntax': ['error', ONE_DECLARATION, UNLIMITED_WAIT],
    },
  },
  // Invalid boundary inputs and deliberately partial SDK doubles are test data.
  {
    files: ['tests/**/*.ts', 'packages/*/test/**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'as', objectLiteralTypeAssertions: 'allow' },
      ],
    },
  },
  {
    files: ['packages/config/src/versions.ts'],
    rules: { 'gyblos/version-pins': 'error' },
  },
  {
    files: ['apps/desktop/src/wallet/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_DECLARATION,
        {
          selector: "NewExpression[callee.name='Error']",
          message:
            'Fail with a WALLET_STORE_ERROR code (store-error.ts) or a sibling wallet catalog instead of a plain Error.',
        },
      ],
    },
  },
];
