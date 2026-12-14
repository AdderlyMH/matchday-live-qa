// @ts-check
import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const RULE_4 =
  'CLAUDE.md rule 4: no fixed sleeps in tests. Wait on a condition (a socket message, a virtual clock advance) instead.';
const RULE_7 =
  'CLAUDE.md rule 7: never skip, disable or focus a test to get green. Quarantine needs an issue, an owner and an expiry date.';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/coverage/',
      'reports/',
      '.idea/',
      'android/**/build/',
      'android/.gradle/',
      'android/.kotlin/',
    ],
  },
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      eqeqeq: 'error',
      // Determinism: replays must give the same event log (see live-sim/README.md).
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'live-sim must be deterministic: no Math.random.',
        },
      ],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // tv-web runs in the browser: browser globals, React hook rules and JSX
    // accessibility rules (risk R-11).
    files: ['tv-web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['tv-web/**/*.tsx'],
    extends: [reactHooks.configs.flat['recommended-latest'], jsxA11y.flatConfigs.strict],
    rules: {
      // Exhaustive deps is a correctness rule here, not a hint.
      'react-hooks/exhaustive-deps': 'error',
      // A scrollable region (the match feed) must be reachable by keyboard
      // (WCAG 2.1.1, axe scrollable-region-focusable), so role="region" may
      // take tabIndex. Every other non-interactive element still may not.
      'jsx-a11y/no-noninteractive-tabindex': [
        'error',
        { tags: [], roles: ['tabpanel', 'region'], allowExpressionValues: true },
      ],
    },
  },
  {
    // The e2e suite runs in Node (Jest + Puppeteer); its page.evaluate callbacks
    // run in the browser. It is type-checked with tv-web/tsconfig.e2e.json.
    files: ['tv-web/e2e/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: {
        projectService: false,
        project: './tv-web/tsconfig.e2e.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // The app's own code: no Node APIs (they do not exist in the browser).
    files: ['tv-web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, process: 'off', Buffer: 'off' } },
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'tv-web/src runs in the browser.' }] },
      ],
    },
  },
  {
    // Tests and the e2e suite (harness included): the sleep and skip bans apply.
    files: ['**/test/**/*.{ts,tsx}', '**/*.test.{ts,tsx}', 'tv-web/e2e/**/*.ts'],
    languageOptions: { globals: { ...globals.jest } },
    rules: {
      // Jest's asymmetric matchers (expect.any, expect.objectContaining) are typed `any`.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      'no-restricted-globals': [
        'error',
        { name: 'setTimeout', message: RULE_4 },
        { name: 'setInterval', message: RULE_4 },
        { name: 'setImmediate', message: RULE_4 },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'timers', message: RULE_4 },
            { name: 'node:timers', message: RULE_4 },
            { name: 'timers/promises', message: RULE_4 },
            { name: 'node:timers/promises', message: RULE_4 },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'CallExpression[callee.name=/^(sleep|delay|wait|pause)$/i]', message: RULE_4 },
        {
          selector:
            'CallExpression[callee.property.name=/^(setTimeout|setInterval|waitForTimeout|sleep)$/]',
          message: RULE_4,
        },
        { selector: 'FunctionDeclaration[id.name=/^(sleep|delay)$/i]', message: RULE_4 },
        { selector: 'VariableDeclarator[id.name=/^(sleep|delay)$/i]', message: RULE_4 },
        {
          selector:
            'MemberExpression[object.name=/^(it|test|describe)$/][property.name=/^(skip|only|todo)$/]',
          message: RULE_7,
        },
        {
          selector: 'CallExpression[callee.name=/^(xit|xtest|xdescribe|fit|fdescribe)$/]',
          message: RULE_7,
        },
      ],
    },
  },
  prettier,
);
