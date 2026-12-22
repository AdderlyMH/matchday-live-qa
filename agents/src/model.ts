/** What the triage harness needs from a model: one prompt in, one text out. Tests use a fake. */
export interface Prompt {
  system: string;
  user: string;
}

export interface ModelReply {
  text: string;
  /** Claude Code's own estimate at list prices; a subscription is not billed per call. */
  cost_usd: number | null;
  duration_ms: number | null;
}

export interface TriageModel {
  readonly name: string;
  ask(prompt: Prompt): Promise<ModelReply>;
}

/**
 * The call itself failed: there is no answer to judge.
 *   limit: the plan's usage limit; auth: not signed in; api: the API failed;
 *   cli: Claude Code could not run, or did something a locked-down call must not.
 */
export type ModelErrorKind = 'limit' | 'auth' | 'api' | 'cli';

export class ModelError extends Error {
  constructor(
    readonly kind: ModelErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}
