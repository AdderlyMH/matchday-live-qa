import { FLAG_NAME_PATTERN } from '../domain/events';

/** Kill-switch flags by name, for example `{ "polls.enabled": true }`. */
export type Flags = Readonly<Record<string, boolean>>;

export class UnknownFlagError extends Error {
  constructor(readonly flag: string) {
    super(`unknown flag ${flag}`);
    this.name = 'UnknownFlagError';
  }
}

export class InvalidFlagNameError extends Error {
  constructor(readonly flag: string) {
    super(
      `invalid flag name ${JSON.stringify(flag)}: use dotted lowercase words, for example polls.enabled`,
    );
    this.name = 'InvalidFlagNameError';
  }
}

export function isValidFlagName(name: string): boolean {
  return FLAG_NAME_PATTERN.test(name);
}

/** Returns a copy of `flags` with `name` set. Never mutates its input. */
export function setFlag(flags: Flags, name: string, enabled: boolean): Flags {
  return { ...flags, [name]: enabled };
}

/**
 * The declared flags with some initial values replaced (`POST /control/load`
 * with `flags`, R-07: a migration parity run starts a scenario with a flag
 * on, without a flag_change event that would shift every seq number). Only
 * declared flags can be given. Never mutates its inputs.
 */
export function overrideFlags(declared: Flags, overrides: Flags): Flags {
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(declared, name)) throw new UnknownFlagError(name);
  }
  return { ...declared, ...overrides };
}

/**
 * The set of flags a scenario declares. Only declared flags can be changed:
 * a typo in a kill-switch name must fail loudly, not create a new flag that no
 * client reads.
 */
export class FlagStore {
  private readonly declared: ReadonlySet<string>;

  constructor(initial: Flags) {
    for (const name of Object.keys(initial)) {
      if (!isValidFlagName(name)) throw new InvalidFlagNameError(name);
    }
    this.declared = new Set(Object.keys(initial));
  }

  /** Throws if `name` cannot be changed; returns it otherwise. */
  assertChangeable(name: string): string {
    if (!isValidFlagName(name)) throw new InvalidFlagNameError(name);
    if (!this.declared.has(name)) throw new UnknownFlagError(name);
    return name;
  }

  names(): string[] {
    return [...this.declared].sort();
  }
}
