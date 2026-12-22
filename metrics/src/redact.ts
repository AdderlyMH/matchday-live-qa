/**
 * Messages go into records that are uploaded, committed to a public branch
 * and shown on a public page: nothing but test names and messages is kept,
 * and secrets are taken out of the messages first (ADR 0016, privacy).
 */

const REDACTED = '[redacted]';

/** An ANSI colour or cursor sequence (ESC [ ... letter), built without a control character in a literal. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const RULES: [RegExp, string][] = [
  // GitHub tokens: classic, OAuth, app installation, user-to-server, refresh, fine-grained.
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED],
  // JSON Web Tokens (the OIDC token, signed artifact URLs).
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // Cloud access keys.
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  // Authorization headers and bearer tokens.
  [/\b(authorization\s*[:=]\s*)(?:bearer|token|basic)?\s*[^\s"',]+/gi, `$1${REDACTED}`],
  [/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${REDACTED}`],
  // Credentials in a URL: scheme://user:password@host or scheme://token@host.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${REDACTED}@`],
  // Secret-looking query parameters (signed URLs, tokens).
  [
    /([?&](?:token|access_token|auth|sig|signature|se|sv|key|api_key|apikey|password|secret|code|x-amz-[a-z-]+)=)[^&\s"'#]+/gi,
    `$1${REDACTED}`,
  ],
  // key=value or key: value with a secret-sounding key.
  [
    /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|token)\s*[=:]\s*)(?!\[redacted\])[^\s"',;]+/gi,
    `$1${REDACTED}`,
  ],
];

export function redact(text: string): string {
  let out = text.replace(ANSI, '').replace(CONTROL, '');
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

/**
 * A message as stored: redacted, lines joined with " | ", whitespace
 * collapsed, at most `max` characters (the last one an ellipsis).
 */
export function cleanMessage(text: string | null | undefined, max = 500): string | null {
  if (text === null || text === undefined) return null;
  const oneLine = redact(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join(' | ');
  if (oneLine.length === 0) return null;
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}
