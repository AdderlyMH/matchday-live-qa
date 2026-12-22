// @ts-check
/**
 * The generated dashboard in real Chrome (Puppeteer) with axe-core: the
 * checks jsdom cannot make (colour contrast, focus order on a laid-out page).
 * Run by `npm run test:a11y --workspace @matchday/metrics` and by
 * .github/workflows/metrics.yml before the page is deployed.
 *
 * @type {import('jest').Config}
 */
const base = require('./jest.config.js');

const config = {
  ...base,
  displayName: 'metrics-a11y',
  testMatch: ['**/browser/**/*.test.ts'],
  collectCoverageFrom: undefined,
  coverageThreshold: undefined,
  testTimeout: 60_000,
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/metrics-a11y',
        outputName: 'junit.xml',
        suiteName: 'metrics-a11y',
      },
    ],
  ],
};

module.exports = config;
