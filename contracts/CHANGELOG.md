# Contracts changelog

One version for every contract in `contracts/schemas` (`CONTRACT_VERSION`). Rules: [VERSIONING.md](VERSIONING.md). Every version has a section here saying what changed and why; `npm run contracts:compat` fails without it.

## 1.0.0

First version (phase 5A). Generated from the providers' zod schemas:

- live-sim `GET /live`: `snapshot` (with `reset`), `resumed`, `event` (ten event types), the query (`since` and `run` together) and close code 4001.
- live-sim HTTP: `GET /polls`, `GET /polls/:id`, `GET /time`, the error body.
- vote-service `GET /live`: `tally_snapshot`, `poll_state`, `tally` (with `final`), close code 4001.
- vote-service HTTP: `POST /polls/:id/votes` (request with `Idempotency-Key`, 201 and 200 replay, 409 `already_voted`, 409 `poll_closed`), `GET /polls/:id`, `GET /health`, the error body.

First consumer: tv-web (`contracts/pacts`).
