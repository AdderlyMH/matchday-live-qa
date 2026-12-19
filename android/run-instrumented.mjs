// Runs the Android instrumented tests on the connected device or emulator and
// collects their reports (npm run android:test:instrumented):
// 1. turns the three animation scales off on the device (and restores them
//    afterwards, also on failure);
// 2. runs gradlew connectedDebugAndroidTest (extra arguments are passed on,
//    for example -Pandroid.testInstrumentationRunnerArguments.class=<class>);
// 3. copies the JUnit XML to reports/junit/android/ (plan-check reads it),
//    the failure artifacts to reports/android/failures/ and the parity traces
//    (phase 7B) to reports/parity/android/ (npm run parity -- --platform android).
//    Both come off the device the same way: written to TestStorage by the
//    tests, pulled by AGP into connected_android_test_additional_output.
// Needs: the Compose stack (npm run compose:up) and the network switch
// (npm run net-switch). See android/README.md.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = dirname(fileURLToPath(import.meta.url));
const root = dirname(android);
const windows = process.platform === 'win32';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? (windows ? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk') : '');
const adb = existsSync(join(sdk, 'platform-tools', windows ? 'adb.exe' : 'adb')) ? join(sdk, 'platform-tools', windows ? 'adb.exe' : 'adb') : 'adb';
const SCALES = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'];

function adbShell(...args) {
  const result = spawnSync(adb, ['shell', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`adb shell ${args.join(' ')} failed: ${result.stderr || result.error}`);
  return result.stdout.trim();
}

// TestStorage output (failure artifacts, parity traces) of THIS run only: an old trace must never be paired with a new one.
const extra = join(android, 'app', 'build', 'outputs', 'connected_android_test_additional_output', 'debugAndroidTest', 'connected');
rmSync(extra, { recursive: true, force: true });

const saved = Object.fromEntries(SCALES.map((s) => [s, adbShell('settings', 'get', 'global', s)]));
let status;
try {
  for (const s of SCALES) adbShell('settings', 'put', 'global', s, '0');
  console.log(`animations off (were ${JSON.stringify(saved)})`);
  const wrapper = windows ? `"${join(android, 'gradlew.bat')}"` : join(android, 'gradlew');
  const gradle = spawnSync(wrapper, ['connectedDebugAndroidTest', '--console=plain', ...process.argv.slice(2)], {
    cwd: android,
    stdio: 'inherit',
    shell: windows,
  });
  status = gradle.status ?? 1;
} finally {
  for (const s of SCALES) {
    // "null" means the setting was never set: delete it again, so the device is exactly as before.
    if (saved[s] === 'null' || saved[s] === '') adbShell('settings', 'delete', 'global', s);
    else adbShell('settings', 'put', 'global', s, saved[s]);
  }
  console.log('animations restored');
  // Safety net: a test that changes the screen (ScreenOverrideRule) restores it itself, but not if
  // its process died first. Resetting an unchanged screen does nothing.
  adbShell('wm', 'size', 'reset');
  adbShell('wm', 'density', 'reset');
  console.log('screen size and density reset');

  const results = join(android, 'app', 'build', 'outputs', 'androidTest-results', 'connected', 'debug');
  const junitOut = join(root, 'reports', 'junit', 'android');
  rmSync(junitOut, { recursive: true, force: true });
  mkdirSync(junitOut, { recursive: true });
  const xml = existsSync(results) ? readdirSync(results).filter((f) => f.endsWith('.xml')) : [];
  for (const f of xml) cpSync(join(results, f), join(junitOut, f.replace(/[^A-Za-z0-9._-]+/g, '_')));
  console.log(`JUnit XML: ${xml.length} file(s) -> ${junitOut}`);

  const failuresOut = join(root, 'reports', 'android', 'failures');
  const parityOut = join(root, 'reports', 'parity', 'android');
  rmSync(failuresOut, { recursive: true, force: true });
  rmSync(parityOut, { recursive: true, force: true });
  if (existsSync(extra)) {
    for (const device of readdirSync(extra)) {
      const dir = join(extra, device, 'failures');
      if (existsSync(dir)) cpSync(dir, failuresOut, { recursive: true });
      const traces = join(extra, device, 'parity');
      if (existsSync(traces)) cpSync(traces, parityOut, { recursive: true });
    }
  }
  const traced = existsSync(parityOut) ? readdirSync(parityOut).filter((f) => f.endsWith('.json')) : [];
  console.log(`parity traces: ${traced.length} file(s) -> ${parityOut}`);
  const failed = existsSync(failuresOut) ? readdirSync(failuresOut) : [];
  console.log(failed.length ? `failure artifacts: ${failuresOut} (${failed.join(', ')})` : 'no failure artifacts');
}
process.exit(status ?? 1);
