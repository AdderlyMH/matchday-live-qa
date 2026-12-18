// @ts-check
/**
 * Jest for tv-web: unit tests of the plain TypeScript modules (src/logic,
 * src/app) and component and accessibility tests with React Testing Library
 * in jsdom. Same @swc/jest transform as the other workspaces, with TSX and the
 * automatic JSX runtime; CSS imports are stubbed. See docs/adr/0004-tv-web-design.md.
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'tv-web',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  transform: {
    '^.+\\.tsx?$': [
      '@swc/jest',
      {
        jsc: {
          parser: { syntax: 'typescript', tsx: true },
          transform: { react: { runtime: 'automatic' } },
          target: 'es2022',
        },
        module: { type: 'commonjs' },
        sourceMaps: 'inline',
      },
    ],
  },
  moduleNameMapper: {
    '\\.css$': '<rootDir>/test/helpers/style-stub.cjs',
    // The parity comparer (test-plan/parity) is read from source, as the e2e suite reads it.
    '^@matchday/parity$': '<rootDir>/../test-plan/parity/src/index.ts',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'cjs', 'json'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/main.tsx'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/tv-web',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/tv-web',
        outputName: 'unit.xml',
        suiteName: 'tv-web',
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
