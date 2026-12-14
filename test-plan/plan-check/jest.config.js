// @ts-check
/**
 * Jest for plan-check. Same transform as the other Node workspaces (see
 * docs/adr/0002-live-sim-stack.md); TypeScript is checked by `npm run typecheck`.
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'plan-check',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts'],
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
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['src/**/*.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../../reports/coverage/plan-check',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../../reports/junit/plan-check',
        outputName: 'junit.xml',
        suiteName: 'plan-check',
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
