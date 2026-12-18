// @ts-check
/**
 * Jest for the chaos workspace's own unit tests (test/): the Toxiproxy client,
 * the toxic guard, the protocol-level test clients and the runner, against
 * fake servers. Same transform as the other Node workspaces (see
 * docs/adr/0002-live-sim-stack.md). The experiments need the Compose stack
 * and have their own config (jest.experiments.config.js).
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'chaos',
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
  moduleNameMapper: {
    '^@matchday/live-sim/contract$': '<rootDir>/../live-sim/src/contract.ts',
    '^@matchday/vote-service/contract$': '<rootDir>/../vote-service/src/contract.ts',
    '^@matchday/tv-web-e2e$': '<rootDir>/../tv-web/e2e/harness/index.ts',
    '^@matchday/net-switch$': '<rootDir>/../tools/net-switch/src/index.ts',
    // The harness's session imports the parity trace format (phase 7).
    '^@matchday/parity$': '<rootDir>/../test-plan/parity/src/index.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  // The experiments' harness (src/harness) talks to the real stack: the
  // experiments exercise it, the unit tests cover the logic underneath.
  collectCoverageFrom: [
    'src/toxiproxy/**/*.ts',
    'src/protocol/**/*.ts',
    'src/runner/**/*.ts',
    'src/harness/stats.ts',
    'src/harness/wait.ts',
    '!src/runner/main.ts',
  ],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/chaos',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/chaos',
        outputName: 'junit.xml',
        suiteName: 'chaos',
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
