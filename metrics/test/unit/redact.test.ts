import { cleanMessage, redact } from '../../src/redact';

describe('redact: no secret leaves the runner in a message', () => {
  test.each([
    ['a classic token', 'auth failed for ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_'],
    ['an installation token', 'using ghs_ABCDEFGHIJKLMNOPQRSTUVWX1234', 'ghs_'],
    ['a fine-grained token', 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop', 'github_pat_'],
    ['a JWT', 'id token eyJhbGciOiJSUzI1.eyJzdWIiOiJyZXBvOm.c2lnbmF0dXJlLXZhbHVl', 'eyJhbGci'],
    ['a cloud key', 'key AKIAABCDEFGHIJKLMNOP leaked', 'AKIAABCD'],
    ['an Authorization header', 'Authorization: Bearer abc.def.ghi-123', 'abc.def'],
    ['a bearer token', 'sent bearer 0123456789abcdef0123', '0123456789abcdef'],
    ['credentials in a URL', 'GET https://bot:s3cr3t@registry.example.test/x failed', 's3cr3t'],
    ['a token in a URL', 'git clone https://x-access-token:abc123@example.test/r.git', 'abc123'],
    [
      'a signed URL',
      'download https://blob.example.test/a.zip?sv=2025&sig=AbCd%2Fef&se=2026',
      'AbCd',
    ],
    ['a password pair', 'login with password=hunter22 refused', 'hunter22'],
  ])('%s', (_what, input, secret) => {
    const out = redact(input);
    expect(out).not.toContain(secret);
    expect(out).toContain('[redacted]');
  });

  test('keeps an ordinary failure message as it is', () => {
    const message =
      'Http.swift:111: failed: caught error: "POST http://127.0.0.1:5900/up: network error: The request timed out."';
    expect(redact(message)).toBe(message);
  });

  test('removes ANSI colours and control characters', () => {
    const esc = String.fromCharCode(27);
    expect(redact(`${esc}[31mred${esc}[0m and a bell${String.fromCharCode(7)}`)).toBe(
      'red and a bell',
    );
  });
});

describe('cleanMessage', () => {
  test('joins lines with " | " and collapses whitespace', () => {
    expect(cleanMessage('first   line\n\n  second\tline  \r\nthird')).toBe(
      'first line | second line | third',
    );
  });

  test('truncates with an ellipsis', () => {
    const out = cleanMessage('x'.repeat(600), 100);
    expect(out).toHaveLength(100);
    expect(out?.endsWith('…')).toBe(true);
  });

  test('null for nothing', () => {
    expect(cleanMessage(null)).toBeNull();
    expect(cleanMessage(undefined)).toBeNull();
    expect(cleanMessage(' \n ')).toBeNull();
  });
});
