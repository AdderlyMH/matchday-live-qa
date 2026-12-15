# net-switch

**Phase 3B.** The network switch for end-to-end tests: two TCP proxies, one in front of live-sim and one in front of vote-service, that a test can cut and restore over HTTP. DOWN destroys every open connection through them at once (a WebSocket behind it sees close 1006, as with a real network drop) and refuses new ones; UP lets connections through again, and the client reconnects on its own backoff. The test's own control-API calls go straight to the services, so they are never cut. Why a proxy and not the client's offline mode: [ADR 0006](../../docs/adr/0006-e2e-harness.md) and [ADR 0008](../../docs/adr/0008-android-instrumented-harness.md).

Two users:

- **tv-web's e2e harness** imports `SwitchableProxy` and `startNetControl` from this package (mapped to source, no build step) and starts them on free ports inside Jest.
- **The Android instrumented tests** use the **CLI**, started once next to the Compose stack. The emulator reaches the host's 127.0.0.1 as 10.0.2.2, so the fixed ports below are all it needs.

## Run the CLI

From the repo root (PowerShell or any shell), with the Compose stack up:

```powershell
npm run compose:up
npm run net-switch                       # builds, then runs with the defaults below
npm run net-switch -- --live-port 6000   # any option after --
```

It prints one line when ready, and `net-switch stopped` after SIGINT or SIGTERM (Ctrl+C):

```text
net-switch ready: live-sim 127.0.0.1:5000 -> 127.0.0.1:4000, vote-service 127.0.0.1:5100 -> 127.0.0.1:4100, control http://127.0.0.1:5900
```

| option                      | default          | meaning                 |
| --------------------------- | ---------------- | ----------------------- |
| `--live-port <port>`        | `5000`           | live-sim proxy port     |
| `--live-target <host:port>` | `127.0.0.1:4000` | where live-sim is       |
| `--vote-port <port>`        | `5100`           | vote-service proxy port |
| `--vote-target <host:port>` | `127.0.0.1:4100` | where vote-service is   |
| `--control-port <port>`     | `5900`           | control server port     |
| `-h`, `--help`              |                  | usage                   |

Everything binds to 127.0.0.1. Exit codes: 0 after a clean stop or `--help`, 1 if a port is taken (nothing is left listening), 2 for a bad option.

## Control API

| method | path     | does                                                          |
| ------ | -------- | ------------------------------------------------------------- |
| GET    | `/state` | The state of both proxies.                                    |
| POST   | `/down`  | Cuts every open connection through both and refuses new ones. |
| POST   | `/up`    | Lets connections through again.                               |

Each answers `[{ name, up, open, accepted, refused }, …]` (`live-sim`, `vote-service`); anything else is 404. From the emulator: `http://10.0.2.2:5900/down`. From PowerShell: `Invoke-RestMethod -Method Post http://127.0.0.1:5900/down`.

## Tests

`npm test --workspace @matchday/net-switch` (`test:ci` with coverage, threshold 85 % lines and branches; JUnit in `reports/junit/net-switch/`). The tests use real sockets on free ports: piping both ways, DOWN destroying open connections (the client sees the close), refusals while DOWN and the state counts, fixed ports, a taken port, the control API, argument parsing, and the CLI's ready line, stop and exit codes. They wait on events (a socket's close, the first printed line), never on time.

## Layout

`src/proxy.ts` (`SwitchableProxy`) and `src/control.ts` (`startNetControl`, `netSwitch`) moved here from `tv-web/e2e/harness/` in phase 3B (`git mv`, so `git log --follow` shows their history); `src/args.ts` (options), `src/cli.ts` (`startNetSwitch`, `runCli`), `src/main.ts` (the process entry point).
