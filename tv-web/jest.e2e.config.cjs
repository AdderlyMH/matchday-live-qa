// @ts-check
/**
 * Jest for the tv-web end-to-end suite (tv-web/e2e): Puppeteer against the
 * Docker Compose stack (live-sim, vote-service) and a built tv-web served by
 * vite preview. The stack is shared, so tests run one at a time in a single
 * worker. No retries: a flaky test is a defect (docs/test-strategy.md).
 * Run with `npm run e2e` (see tv-web/e2e/README.md).
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'tv-web-e2e',
  testEnvironment: 'node',
  roots: ['<rootDir>/e2e'],
  testMatch: ['**/*.e2e.ts'],
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      {
        jsc: { parser: { syntax: 'typescript' }, target: 'es2022' },
        module: { type: 'commonjs' },
        sourceMaps: 'inline',
      },
    ],
  },
  // The network switch (tools/net-switch) is read from source: no build step needed.
  moduleNameMapper: {
    '^@matchday/net-switch$': '<rootDir>/../tools/net-switch/src/index.ts',
    // The parity trace format and comparer (test-plan/parity), from source too.
    '^@matchday/parity$': '<rootDir>/../test-plan/parity/src/index.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'mjs', 'cjs', 'json'],
  globalSetup: '<rootDir>/e2e/harness/global-setup.ts',
  globalTeardown: '<rootDir>/e2e/harness/global-teardown.ts',
  maxWorkers: 1,
  // Bounds a hang only: every wait inside a test is on a condition.
  testTimeout: 120_000,
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/tv-web',
        outputName: 'e2e.xml',
        suiteName: 'tv-web-e2e',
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
