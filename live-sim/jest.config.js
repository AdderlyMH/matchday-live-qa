// @ts-check
/**
 * Jest for live-sim. TypeScript is compiled by @swc/jest (no type checking at
 * test time: `npm run typecheck` does that), so no experimental Node flags and
 * no ts-node are needed. See docs/adr/0002-live-sim-stack.md.
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'live-sim',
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
  // Contract tests (test/contract) use the contracts workspace's helpers from source.
  moduleNameMapper: {
    '^@matchday/contracts/testing$': '<rootDir>/../contracts/src/testing.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/live-sim',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/live-sim',
        outputName: 'junit.xml',
        suiteName: 'live-sim',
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
