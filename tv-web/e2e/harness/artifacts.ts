/**
 * Failure artifacts, written to reports/e2e/<test title>/ when a test fails:
 * error.txt, screenshot.png (full page), page.html, recorder.json,
 * console.log, control-calls.json and, if docker is available, compose.log
 * (the last minute of the stack's logs).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'puppeteer';
import { ARTIFACTS_DIR, REPO_ROOT } from './env';
import type { ControlCall } from './stack-client';

/** A folder name that is safe on Windows, macOS and Linux. */
export function artifactFolderName(title: string): string {
  const safe = Array.from(title, (c) => (c.charCodeAt(0) < 32 ? '_' : c))
    .join('')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return safe.slice(0, 120) || 'untitled';
}

export interface ArtifactSource {
  page: Page;
  consoleLines: readonly string[];
  controlCalls: readonly ControlCall[];
}

export interface ArtifactOptions {
  /** Parent folder; the test's folder goes inside it. Default reports/e2e. */
  dir?: string;
  /** docker arguments before `logs` (for another Compose project). Default `['compose']`. */
  composeArgs?: readonly string[];
}

function composeLogs(composeArgs: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'docker',
      [...composeArgs, 'logs', '--since', '1m', '--no-color', '--timestamps'],
      { cwd: REPO_ROOT, timeout: 20_000, maxBuffer: 20 * 1024 * 1024 },
      (error, stdout, stderr) =>
        resolve(error ? `docker compose logs failed: ${error.message}\n${stderr}` : stdout),
    );
  });
}

/** Writes what is available; a step that fails is noted in its file and never hides the test's own error. */
export async function dumpArtifacts(
  title: string,
  error: unknown,
  sources: readonly ArtifactSource[],
  options: ArtifactOptions = {},
): Promise<string> {
  const dir = path.join(options.dir ?? ARTIFACTS_DIR, artifactFolderName(title));
  mkdirSync(dir, { recursive: true });
  const note = async (file: string, produce: () => Promise<string | Buffer>) => {
    try {
      writeFileSync(path.join(dir, file), await produce());
    } catch (e) {
      writeFileSync(path.join(dir, `${file}.error.txt`), String((e as Error).stack ?? e));
    }
  };
  await note('error.txt', () => Promise.resolve(String((error as Error)?.stack ?? error)));
  for (const [i, source] of sources.entries()) {
    const suffix = sources.length > 1 ? `-${i + 1}` : '';
    const { page } = source;
    await note(`screenshot${suffix}.png`, async () =>
      Buffer.from(await page.screenshot({ fullPage: true })),
    );
    await note(`page${suffix}.html`, () => page.content());
    await note(`recorder${suffix}.json`, async () =>
      JSON.stringify(
        await page.evaluate(() => (window as unknown as { __e2e?: unknown }).__e2e ?? null),
        null,
        2,
      ),
    );
    await note(`console${suffix}.log`, () => Promise.resolve(source.consoleLines.join('\n')));
    await note(`control-calls${suffix}.json`, () =>
      Promise.resolve(JSON.stringify(source.controlCalls, null, 2)),
    );
  }
  await note('compose.log', () => composeLogs(options.composeArgs ?? ['compose']));
  return dir;
}
