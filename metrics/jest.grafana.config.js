// @ts-check
/**
 * Alert parity against a running Grafana (docker-compose.metrics.yml, phase
 * 8B, docs/adr/0017-grafana-as-code.md): `npm run metrics:grafana:test`, after
 * `npm run metrics:grafana:up`. Not part of `npm test`: it needs Docker.
 * The fixtures run one after another (they share the one PostgreSQL), and
 * each waits on Grafana's evaluation with a deadline (src/grafana/wait.ts).
 *
 * @type {import('jest').Config}
 */
const base = require('./jest.config.js');

const config = {
  ...base,
  displayName: 'metrics-grafana',
  testMatch: ['**/grafana/**/*.test.ts'],
  collectCoverageFrom: undefined,
  coverageThreshold: undefined,
  maxWorkers: 1,
  // Above the parity's own deadline (60 s per fixture), so that deadline is the one that reports.
  testTimeout: 90_000,
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/metrics-grafana',
        outputName: 'junit.xml',
        suiteName: 'metrics-grafana',
        classNameTemplate: '{classname}',
        titleTemplate: '{title}',
        ancestorSeparator: ' > ',
      },
    ],
  ],
};

module.exports = config;
