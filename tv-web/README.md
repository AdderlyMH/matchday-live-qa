# tv-web

**Phase 2.** React + Vite "10-foot" TV interface, used with a remote control (D-pad: up, down, left, right, OK, back).

What will live here:

- The match companion UI: score bar, event feed, player overlay, live polls.
- Spatial D-pad focus management with a visible focus ring and screen-reader labels.
- Unit and component tests (Jest) and end-to-end tests (Puppeteer) driven against live-sim with the virtual clock.
- Every element a test touches has a `data-testid` that follows the shared id rule in `../test-plan/FORMAT.md`.

Owned by the TV web team.
