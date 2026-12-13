# vote-service

**Phase 1.** Node 24 + TypeScript service that accepts and counts votes for live polls.

What will live here:

- Poll lifecycle driven by live-sim events (`poll_open`, `poll_close`).
- Vote submission that is safe to retry: one vote per member per poll, whatever the number of retries, reconnects or duplicate requests.
- Live tallies pushed back to clients.
- Unit and component tests (Jest), including burst-of-votes and reconnect-during-vote cases.

Owned by the vote-service team. Its API is described in `../contracts` (phase 5).
