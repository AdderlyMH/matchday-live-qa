// @ts-check
/**
 * Jest for agents. Same transform as the other Node workspaces (see
 * docs/adr/0002-live-sim-stack.md); TypeScript is checked by `npm run typecheck`.
 * No test calls Claude: every model is a fake, so CI needs no token
 * (docs/adr/0018-triage-agent.md).
 *
 * @type {import('jest').Config}
 */
const config = {
  displayName: 'agents',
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
    '^@matchday/metrics$': '<rootDir>/../metrics/src/index.ts',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  // The main.ts files only read process.argv and the environment and call commands.ts.
  collectCoverageFrom: ['src/**/*.ts', '!src/**/main.ts'],
  coverageProvider: 'v8',
  coverageDirectory: '<rootDir>/../reports/coverage/agents',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary', 'cobertura'],
  coverageThreshold: {
    global: { lines: 85, branches: 85 },
  },
  reporters: [
    'default',
    [
      'jest-junit',
      {
        outputDirectory: '<rootDir>/../reports/junit/agents',
        outputName: 'junit.xml',
        suiteName: 'agents',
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
