// Runs the Gradle wrapper in android/ with the given arguments, on Windows
// (gradlew.bat) and Linux/macOS (./gradlew) alike. Used by the root npm
// scripts android:test and android:build.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
// An absolute path: cmd.exe does not search the current folder when
// NoDefaultCurrentDirectoryInExePath is set. Quoted for paths with spaces.
const wrapper = windows ? `"${join(cwd, 'gradlew.bat')}"` : join(cwd, 'gradlew');
const result = spawnSync(wrapper, process.argv.slice(2), {
  cwd,
  stdio: 'inherit',
  shell: windows, // a .bat file needs cmd.exe
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
