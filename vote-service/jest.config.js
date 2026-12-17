// @ts-check
/**
 * Jest for vote-service: unit, component and burst tests. Same transform as
 * live-sim (see docs/adr/0002-live-sim-stack.md). The smoke suite runs against
 * a running stack and has its own config (jest.smoke.config.js).
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'vote-service',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/test/smoke/'],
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
  // Component tests start a real live-sim from its source: no build step needed.
  moduleNameMapper: {
    '^@matchday/live-sim$': '<rootDir>/../live-sim/src/index.ts',
    // Contract tests (test/contract) use the contracts workspace's helpers from source.
    '^@matchday/contracts/testing$': '<rootDir>/../contracts/src/testing.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/vote-service',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/vote-service',
        outputName: 'junit.xml',
        suiteName: 'vote-service',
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
