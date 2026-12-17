// @ts-check
/**
 * Jest for contracts: the generator, the drift check, the examples, the
 * AsyncAPI documents and the compatibility rules. Same transform as the other
 * Node workspaces (see docs/adr/0002-live-sim-stack.md and 0013).
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'contracts',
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
  // The providers' contract entry points are read from source: no build step needed.
  moduleNameMapper: {
    '^@matchday/live-sim/contract$': '<rootDir>/../live-sim/src/contract.ts',
    '^@matchday/vote-service/contract$': '<rootDir>/../vote-service/src/contract.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['src/**/*.ts', '!src/cli/*.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/contracts',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/contracts',
        outputName: 'junit.xml',
        suiteName: 'contracts',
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
