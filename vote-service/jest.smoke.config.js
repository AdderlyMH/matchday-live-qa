// @ts-check
/**
 * Smoke suite: runs against an already running stack (docker compose) at
 * LIVE_SIM_URL and VOTE_URL. Not part of `npm test`; run `npm run test:smoke`.
 *
 * @type {import('jest').Config}
 */
const base = require('./jest.config.js');

/** @type {import('jest').Config} */
const config = {
  displayName: 'vote-service-smoke',
  testEnvironment: 'node',
  roots: ['<rootDir>/test/smoke'],
  testMatch: ['**/*.smoke.test.ts'],
  transform: base.transform,
  moduleFileExtensions: ['ts', 'js', 'json'],
  // The stack answers over real HTTP; give the whole suite one serial worker.
  maxWorkers: 1,
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/smoke',
        outputName: 'junit.xml',
        suiteName: 'smoke',
        classNameTemplate: '{classname}',
        titleTemplate: '{title}',
        ancestorSeparator: ' > ',
      },
    ],
  ],
};

module.exports = config;
