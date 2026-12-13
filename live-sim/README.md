# live-sim

**Phase 1.** Node 24 + TypeScript event server that plays a live match for every client.

What will live here:

- A **scenario engine** that replays scripted timelines (kick-off, goal, ad break start/end, poll open/close, half time) from YAML/JSON scenario files.
- A **virtual clock** so tests can move time forward instead of waiting on real time.
- A **test control API** (HTTP, test builds only) to load a scenario, start, pause, seek, inject duplicates, reorder or drop messages, and skew the timestamps one client sees.
- **Kill-switch flags** (for example `polls.enabled`, `overlay.v2`) that clients must honour while a show is live.

Owned by the live-sim team. Clients and test suites talk to it only through its published contracts (see `../contracts`, phase 5).
