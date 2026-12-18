Scenarios for the `parity_platforms` tests (test/unit/parity-runs.test.ts):
VOTE-003 runs its overlay.v2 parity runs on tv-web and android, PARITY-001
only on android. Reports: junit-reports/parity-mobile-green (every required
run present and passed) and parity-mobile-missing (android's VOTE-003 has no
overlay.v2 runs; tv-web runs PARITY-001 with overlay.v2, which is not listed).
