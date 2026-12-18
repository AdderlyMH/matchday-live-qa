// @ts-check
/**
 * Jest for the chaos experiments (experiments/CH-*.test.ts). They need the
 * chaos Compose stack (docker-compose.chaos.yml) and are run by
 * `npm run chaos`, which brings the stack up, runs them one at a time, writes
 * chaos/reports and tears the stack down (src/runner). Run them by hand only
 * against a stack you started with `npm run chaos:up`.
 *
 * testTimeout bounds a hang; it is never the wait (CLAUDE.md rule 4). Every
 * wait inside an experiment is a condition with its own, shorter bound.
 *
 * @type {import('jest').Config}
 */
const reportsDir = process.env.CHAOS_REPORTS_DIR ?? `${__dirname}/reports`;
const iteration = process.env.CHAOS_ITERATION ?? '1';

const config = {
  displayName: 'chaos-experiments',
  testEnvironment: 'node',
  roots: ['<rootDir>/experiments'],
  testMatch: ['**/CH-0*.test.ts'],
  // One shared stack, one shared Toxiproxy: experiments never run in parallel.
  maxWorkers: 1,
  testTimeout: 180_000,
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
    // The real tv-web in a browser (phase 6B): tv-web's e2e harness entry point.
    '^@matchday/tv-web-e2e$': '<rootDir>/../tv-web/e2e/harness/index.ts',
    '^@matchday/net-switch$': '<rootDir>/../tools/net-switch/src/index.ts',
    // The harness's session imports the parity trace format (phase 7).
    '^@matchday/parity$': '<rootDir>/../test-plan/parity/src/index.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'mjs', 'cjs', 'json'],
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: reportsDir,
        outputName: `junit-${iteration}.xml`,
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
