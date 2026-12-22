// @ts-check
/**
 * Jest for metrics. Same transform as the other Node workspaces (see
 * docs/adr/0002-live-sim-stack.md); TypeScript is checked by `npm run typecheck`.
 * The browser accessibility check of the generated page has its own config
 * (jest.browser.config.js, `npm run test:a11y`): it needs Chrome.
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'metrics',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/unit/**/*.test.ts'],
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      {
        jsc: { parser: { syntax: 'typescript' }, target: 'es2024' },
        module: { type: 'commonjs' },
        sourceMaps: 'inline',
      },
    ],
  },
  moduleFileExtensions: ['ts', 'js', 'mjs', 'cjs', 'json'],
  // main.ts only reads process.argv and the environment and calls commands.ts.
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/metrics',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/metrics',
        outputName: 'junit.xml',
        suiteName: 'metrics',
        classNameTemplate: '{classname}',
        titleTemplate: '{title}',
        ancestorSeparator: ' > ',
        addFileAttribute: 'true',
        reportTestSuiteErrors: 'true',
      },
    ],
  ],
};

module.exports = config;
