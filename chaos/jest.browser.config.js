// @ts-check
/**
 * Jest for the browser experiments (experiments/CH-1nn-*.test.ts, phase 6B):
 * the real tv-web in Chrome behind Toxiproxy. Same as the protocol
 * experiments' config (jest.experiments.config.js), plus a global setup that
 * starts vite preview and Chrome outside the test sandbox. The runner starts
 * it with --experimental-vm-modules (Puppeteer is ESM-only).
 *
 * @type {import('jest').Config}
 */
const base = require('./jest.experiments.config.js');

const iteration = process.env.CHAOS_ITERATION ?? '1';
const reportsDir = process.env.CHAOS_REPORTS_DIR ?? `${__dirname}/reports`;

const config = {
  ...base,
  displayName: 'chaos-browser',
  testMatch: ['**/CH-1*.test.ts'],
  globalSetup: '<rootDir>/src/browser/global-setup.ts',
  globalTeardown: '<rootDir>/src/browser/global-teardown.ts',
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: reportsDir,
        outputName: `junit-browser-${iteration}.xml`,
        suiteName: 'chaos-browser',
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
