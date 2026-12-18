// Runs the iOS checks that do not need a Mac, in the official Swift Docker
// image, so they work on Windows (no Swift toolchain needed) and give the same
// result as the ios-core CI job, which uses the same image as its container.
// Used by the root npm scripts:
//
//   node ios/run-swift.mjs test           unit tests with coverage and JUnit, both packages, 90 % line gates:
//                                         ios/Core (MatchdayCore, MatchdayNet) and the app's Linux check
//                                         (ios/MatchdayLive: Sources/Model and MatchdayLiveTests)
//   node ios/run-swift.mjs test:pacts     the consumer pact tests only (MatchdayCoreTests LiveSimPactTests and
//                                         VoteServicePactTests): rewrite contracts/pacts/ios-*.json (ADR 0013)
//   node ios/run-swift.mjs test:net       the integration tests (MatchdayNet, MatchdayTestKit) against the
//                                         Compose stack (npm run compose:up) and net-switch (npm run net-switch),
//                                         reached from the container through host.docker.internal
//   node ios/run-swift.mjs ui:check       the UI tests' source rules (matchday-source-rules): scenario test
//                                         names against test-plan/scenarios, and no fixed sleeps
//   node ios/run-swift.mjs lint           swift format lint --strict, both packages
//   node ios/run-swift.mjs format         swift format --in-place, both packages
//   node ios/run-swift.mjs project:check  XcodeGen (built from source on Linux) validates ios/project.yml
//                                         and generates the project into the container (not the checkout);
//                                         first checks XCODEGEN_VERSION equals the one in ci.yml
//
// The repo is mounted at /repo. Build products go to named Docker volumes, not
// into the checkout: builds on a Windows bind mount are slow, and the volumes
// keep them between runs. Remove them with
// `docker volume rm matchday-ios-build matchday-xcodegen`.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Must match the ios-core job's container in .github/workflows/ci.yml (ADR 0010). */
export const SWIFT_IMAGE = 'swift:6.3.3';
/** Must match XCODEGEN_VERSION in the ios-app job of .github/workflows/ci.yml (ADR 0011). */
export const XCODEGEN_VERSION = '2.49.1';
const BUILD_VOLUME = 'matchday-ios-build';
const XCODEGEN_VOLUME = 'matchday-xcodegen';
/** JUnit for unit tests. Not reports/junit/ios: plan-check reads that one (phase 4C). */
const JUNIT_CORE = '/repo/reports/junit/ios-core';
const JUNIT_APP = '/repo/reports/junit/ios-app-linux';
const JUNIT_NET = '/repo/reports/junit/ios-net';
const MIN_LINE_COVERAGE = '90';
const LIVE_SIM = 'http://127.0.0.1:4000';
const VOTE_SERVICE = 'http://127.0.0.1:4100';
const NET_SWITCH = 'http://127.0.0.1:5900';
/** The integration targets: they need the stack, so `test` and CI skip them. */
const SKIP_INTEGRATION = '--skip MatchdayNetIntegrationTests --skip MatchdayTestKitIntegrationTests';

// --parallel: on Linux SwiftPM writes the XCTest xUnit file only in parallel mode.
const swiftTest = (scratch, junit, extra) =>
  `swift test --scratch-path ${scratch} -Xswiftc -warnings-as-errors --parallel --disable-swift-testing ` +
  `--xunit-output ${junit} ${extra}`;

const formatPaths = [
  'Core/Package.swift',
  'Core/Sources',
  'Core/Tests',
  'MatchdayLive/Package.swift',
  'MatchdayLive/Sources',
  'MatchdayLive/Tests',
  'MatchdayLive/UITests',
].join(' ');

const tasks = {
  test: {
    workdir: '/repo/ios',
    script: [
      'set -e',
      `rm -rf ${JUNIT_CORE} ${JUNIT_APP} && mkdir -p ${JUNIT_CORE} ${JUNIT_APP}`,
      'cd Core',
      swiftTest(
        '/build/core',
        `${JUNIT_CORE}/MatchdayCore.xml`,
        `--enable-code-coverage ${SKIP_INTEGRATION}`,
      ),
      `sh ../scripts/coverage-check.sh /build/core ${MIN_LINE_COVERAGE} Sources`,
      'cd ../MatchdayLive',
      swiftTest('/build/app', `${JUNIT_APP}/MatchdayLive.xml`, '--enable-code-coverage'),
      `sh ../scripts/coverage-check.sh /build/app ${MIN_LINE_COVERAGE} Sources/Model`,
    ],
  },
  'test:pacts': {
    workdir: '/repo/ios/Core',
    script: [
      'swift test --scratch-path /build/core -Xswiftc -warnings-as-errors --disable-swift-testing ' +
        '--filter "LiveSimPactTests|VoteServicePactTests"',
    ],
  },
  'test:net': {
    workdir: '/repo/ios/Core',
    env: {
      MATCHDAY_LIVE_URL: process.env.MATCHDAY_LIVE_URL ?? 'http://host.docker.internal:4000',
      MATCHDAY_VOTE_URL: process.env.MATCHDAY_VOTE_URL ?? 'http://host.docker.internal:4100',
      MATCHDAY_NET_SWITCH_URL: process.env.MATCHDAY_NET_SWITCH_URL ?? 'http://host.docker.internal:5900',
    },
    preflight: true,
    script: [
      'set -e',
      `rm -rf ${JUNIT_NET} && mkdir -p ${JUNIT_NET}`,
      // One worker: the integration tests share one stack (a load or an advance in a parallel
      // test would land in the middle of another). --parallel is still needed for the JUnit file.
      swiftTest('/build/core', `${JUNIT_NET}/Integration.xml`, '--filter IntegrationTests --num-workers 1'),
    ],
  },
  'ui:check': {
    workdir: '/repo/ios/Core',
    script: [
      'set -e',
      'swift build --scratch-path /build/core --product matchday-source-rules -Xswiftc -warnings-as-errors',
      'rules="$(swift build --scratch-path /build/core --show-bin-path)/matchday-source-rules"',
      '"$rules" names ../MatchdayLive/UITests ../../test-plan/scenarios',
      '"$rules" sleeps ../MatchdayLive/UITests',
      '"$rules" queries ../MatchdayLive/UITests',
    ],
  },
  lint: { workdir: '/repo/ios', script: [`swift format lint --strict --recursive ${formatPaths}`] },
  format: { workdir: '/repo/ios', script: [`swift format --in-place --recursive ${formatPaths}`] },
  'project:check': {
    workdir: '/repo/ios',
    xcodegen: true,
    sameXcodegenAsCi: true,
    script: [
      'set -e',
      'xg=/opt/xcodegen/src/.build/release/xcodegen',
      // Built once from the tagged source (about 5 minutes), then kept in the volume.
      `if [ ! -x "$xg" ] || [ "$($xg --version)" != "Version: ${XCODEGEN_VERSION}" ]; then`,
      '  rm -rf /opt/xcodegen/src',
      `  git clone --quiet --depth 1 --branch ${XCODEGEN_VERSION} https://github.com/yonaskolb/XcodeGen.git /opt/xcodegen/src`,
      '  (cd /opt/xcodegen/src && swift build -c release --product xcodegen)',
      'fi',
      '$xg --version',
      // XcodeGen writes per-user project data and needs a user name; the container has none.
      'export USER=xcodegen',
      // Generate a copy of ios/ inside the container: the checkout never gets an .xcodeproj.
      'rm -rf /tmp/ios && cp -r /repo/ios /tmp/ios',
      '$xg generate --spec /tmp/ios/project.yml --project /tmp/ios',
      'test -f /tmp/ios/MatchdayLive.xcodeproj/project.pbxproj',
      'echo "targets:" && grep -o "name = MatchdayLive[A-Za-z]*;" /tmp/ios/MatchdayLive.xcodeproj/project.pbxproj | sort -u',
      'ls /tmp/ios/MatchdayLive.xcodeproj/xcshareddata/xcschemes',
      // The UI test target really gets its own Swift settings (Swift 5 mode, ADR 0012).
      'sh /repo/ios/scripts/check-uitest-settings.sh /tmp/ios/MatchdayLive.xcodeproj/project.pbxproj',
    ],
  },
};

const name = process.argv[2];
const task = tasks[name];
if (!task) {
  console.error(`usage: node ios/run-swift.mjs <${Object.keys(tasks).join('|')}>`);
  process.exit(2);
}

if (task.preflight) {
  for (const url of [`${LIVE_SIM}/health`, `${VOTE_SERVICE}/health`, `${NET_SWITCH}/state`]) {
    const ok = await fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (!ok) {
      console.error(
        `${url} does not answer: start the stack first with \`npm run compose:up\` and \`npm run net-switch\`.`,
      );
      process.exit(1);
    }
  }
}

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The version lives in two places (here and the ios-app job, which downloads
// that release and checks its SHA-256); this stops them drifting apart.
if (task.sameXcodegenAsCi) {
  const ci = readFileSync(resolve(repo, '.github/workflows/ci.yml'), 'utf8');
  const ciVersion = /^\s*XCODEGEN_VERSION:\s*(\S+)\s*$/m.exec(ci)?.[1];
  if (ciVersion !== XCODEGEN_VERSION) {
    console.error(
      `XcodeGen ${XCODEGEN_VERSION} here, ${ciVersion ?? 'none'} in the ios-app job of ci.yml: ` +
        'change both (and XCODEGEN_SHA256 in ci.yml).',
    );
    process.exit(1);
  }
}

const env = Object.entries(task.env ?? {}).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
const volumes = ['-v', `${repo}:/repo`, '-v', `${BUILD_VOLUME}:/build`];
if (task.xcodegen) volumes.push('-v', `${XCODEGEN_VOLUME}:/opt/xcodegen`);
// No shell: each argument reaches docker as is, so paths with spaces and the
// Windows drive letter need no quoting (Docker Desktop accepts C:\... mounts).
const args = [
  'run',
  '--rm',
  ...env,
  ...volumes,
  '-w',
  task.workdir,
  SWIFT_IMAGE,
  'bash',
  '-c',
  task.script.join('\n'),
];
const result = spawnSync('docker', args, { stdio: 'inherit' });
if (result.error) {
  console.error(`docker: ${result.error.message} (is Docker Desktop running?)`);
  process.exit(1);
}
process.exit(result.status ?? 1);
