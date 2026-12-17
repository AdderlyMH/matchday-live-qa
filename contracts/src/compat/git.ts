/** Reads the contract files at a git ref without checking it out. */
import { execFileSync } from 'node:child_process';
import { REPO_ROOT } from '../paths';

/** Runs git with these arguments in the repo; returns stdout, throws on a non-zero exit. */
export type GitRunner = (args: readonly string[]) => string;

export const realGit: GitRunner = (args) =>
  execFileSync('git', ['-C', REPO_ROOT, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });

export class BaseRefError extends Error {}

export interface ContractsAtRef {
  /** Schema file name -> text; empty when the ref has no contracts/schemas. */
  schemas: Map<string, string>;
  /** CONTRACT_VERSION text, or undefined when the ref has none. */
  version: string | undefined;
}

export function readContractsAt(ref: string, git: GitRunner = realGit): ContractsAtRef {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  } catch {
    throw new BaseRefError(
      `base ref ${ref} not found; fetch it first (git fetch origin main) or pass --base <ref>`,
    );
  }
  const listing = git(['ls-tree', '--name-only', ref, '--', 'contracts/schemas/'])
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.endsWith('.json'));
  const schemas = new Map<string, string>();
  for (const file of listing) {
    schemas.set(file.slice('contracts/schemas/'.length), git(['show', `${ref}:${file}`]));
  }
  let version: string | undefined;
  try {
    version = git(['show', `${ref}:contracts/CONTRACT_VERSION`]);
  } catch {
    version = undefined; // no contracts at that ref yet
  }
  return { schemas, version };
}
