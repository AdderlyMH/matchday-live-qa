# ADR 0002: live-sim stack

- **Status:** Accepted
- **Date:** 2026-12-13

## Context

live-sim is the simulated live match server every other part is tested against (phase 1A). It needs an HTTP API, a WebSocket feed, a test control API, scenario files a person can read, and a test suite that is a showcase in its own right (Jest is required). It is developed on Windows 11 with PowerShell and runs in CI on `ubuntu-latest`, so every script must work on both with no shell-specific syntax. vote-service (phase 1B) will use the same stack, so the choices are made at the workspace level.

## Decision

1. **npm workspaces** with a root `package.json` (`workspaces: ["live-sim", "vote-service"]`) and a shared `tsconfig.base.json`. npm accepts a listed workspace folder that has no `package.json` yet, so vote-service needs no stub. Lint and format run once from the root; typecheck and tests run per workspace with `--workspaces --if-present`.
2. **TypeScript 6.0 in strict mode** (plus `noUncheckedIndexedAccess`, `noImplicitOverride`, `noUnusedLocals`/`Parameters`), compiled to CommonJS with `module: nodenext`. TypeScript 7 (the native Go compiler) is the npm `latest` tag, but typescript-eslint 8.75 supports only `>=4.8.4 <6.1.0`, because TS 7 does not yet offer the JavaScript compiler API that type-aware lint rules need. We move to 7 when typescript-eslint supports it.
3. **Fastify 5 + `@fastify/websocket`** for HTTP and WebSocket.
   - HTTP and WebSocket share one server, one port, one route table and the same hooks, so `GET /live?since=x&run=r` is validated by the same code path as the control routes and a bad query is a plain HTTP 400 on upgrade.
   - `app.listen({ port: 0 })` and `app.close()` make an in-process server on a random free port cheap to start and stop in every test file, which component tests rely on.
   - It is fast, typed, maintained, and has a built-in structured logger (pino) for demo runs.
   - Validation uses zod in the handlers rather than Fastify's JSON-schema validators, so the scenario files, the env config and the API share one schema library and one error shape (`{ error, details: [{ path, message }] }`).
4. **Scenarios in YAML** (the `yaml` package, with duplicate keys rejected) **validated with zod 4**. Strict objects reject unknown fields; cross-field checks (time order, declared polls and flags, unique ids) report the exact path, for example `timeline[1].payload.poll_id`, together with the file name.
5. **Jest 30 with `@swc/jest`** as the TypeScript transform.
   - swc strips types per file in native code: fast, no type checking at test time (that is `npm run typecheck`'s job), and no extra config for decorators or paths.
   - It needs no experimental Node flags. Jest's native ESM mode needs `--experimental-vm-modules`, and Node's built-in type stripping does not reach Jest's module loader; staying on CommonJS output avoids both.
   - ts-jest was the alternative: it type-checks during tests, which is slower and duplicates `tsc`, and its ESM story still needs the same Node flag.
   - Coverage uses Jest's **v8** provider, which works with any transform and needs no Babel instrumentation; threshold 85% lines and branches over `live-sim/src` (`main.ts`, the process entry point, is excluded).
   - `jest-junit` writes `reports/junit/live-sim/junit.xml` for CI and, later, for plan-check.
6. **ESLint 10 (flat config) + typescript-eslint (type-checked rules) + Prettier**, with `eslint-config-prettier` so the two never disagree. Test files have extra rules: `setTimeout`, `setInterval`, `setImmediate`, `timers`/`timers/promises` imports and sleep-style helpers are errors pointing to CLAUDE.md rule 4; `.skip`, `.only`, `xit` and friends are errors pointing to rule 7. `Math.random` is banned everywhere, so replays stay deterministic.
7. **Dependencies pinned to exact versions** (`save-exact`), each the latest stable release at install time, except where a peer range forces otherwise (TypeScript, above; `@types/node` follows the Node 24 runtime, not the newest Node types).

## Consequences

- Positive: one command set for every Node part; tests start a real server in milliseconds; scenario errors are precise enough to fix without reading the code; lint enforces the flake policy, so a reviewer does not have to.
- Negative: type errors in tests surface in `typecheck`, not in `jest`; swc and TypeScript versions must be kept compatible by hand; TypeScript 7's faster compiler is not used yet.
- Follow-ups: move to TypeScript 7 when typescript-eslint supports it; reuse this setup for vote-service (phase 1B).

## Alternatives considered

- **Express + ws.** Two route tables and manual upgrade handling; no built-in validation hooks or logger.
- **Node's built-in `node:test`.** No extra dependencies, but Jest is the tool this project means to show, and `jest-junit` output is what plan-check reads.
- **JSON scenarios.** No comments; YAML lets a scenario explain its own timeline.
