// Runs the MatchdayCore Swift package's checks in the official Swift Docker
// image, so they work on Windows (no Swift toolchain needed) and give the same
// result as the ios-core CI job, which uses the same image as its container.
// Used by the root npm scripts ios:test, ios:lint and ios:format.
//
//   node ios/run-swift.mjs test     swift test with coverage and JUnit, then the 90 % line gate
//   node ios/run-swift.mjs lint     swift format lint --strict
//   node ios/run-swift.mjs format   swift format --in-place
//
// The repo is mounted at /repo. Build products go to a named Docker volume
// (matchday-ios-core-build), not into the checkout: builds on a Windows bind
// mount are slow, and the volume keeps them between runs. Remove it with
// `docker volume rm matchday-ios-core-build`.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Must match the ios-core job's container in .github/workflows/ci.yml (ADR 0010). */
export const SWIFT_IMAGE = 'swift:6.3.3';
const BUILD_VOLUME = 'matchday-ios-core-build';
/** JUnit for the package's unit tests. Not reports/junit/ios: plan-check reads that one (phase 4C). */
const JUNIT_DIR = '/repo/reports/junit/ios-core';
const MIN_LINE_COVERAGE = '90';

const formatPaths = 'Package.swift Sources Tests';
const commands = {
  test: [
    'set -e',
    `rm -rf ${JUNIT_DIR} && mkdir -p ${JUNIT_DIR}`,
    // --parallel: on Linux SwiftPM writes the XCTest xUnit file only in parallel mode.
    `swift test --scratch-path /build -Xswiftc -warnings-as-errors --enable-code-coverage --parallel --disable-swift-testing --xunit-output ${JUNIT_DIR}/MatchdayCore.xml`,
    `sh ../scripts/coverage-check.sh /build ${MIN_LINE_COVERAGE}`,
  ].join('\n'),
  lint: `swift format lint --strict --recursive ${formatPaths}`,
  format: `swift format --in-place --recursive ${formatPaths}`,
};

const task = process.argv[2];
if (!(task in commands)) {
  console.error(`usage: node ios/run-swift.mjs <${Object.keys(commands).join('|')}>`);
  process.exit(2);
}

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// No shell: each argument reaches docker as is, so paths with spaces and the
// Windows drive letter need no quoting (Docker Desktop accepts C:\... mounts).
const args = [
  'run',
  '--rm',
  '-v',
  `${repo}:/repo`,
  '-v',
  `${BUILD_VOLUME}:/build`,
  '-w',
  '/repo/ios/Core',
  SWIFT_IMAGE,
  'bash',
  '-c',
  commands[task],
];
const result = spawnSync('docker', args, { stdio: 'inherit' });
if (result.error) {
  console.error(`docker: ${result.error.message} (is Docker Desktop running?)`);
  process.exit(1);
}
process.exit(result.status ?? 1);
