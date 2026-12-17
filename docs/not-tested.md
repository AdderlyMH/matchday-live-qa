# What is deliberately not tested

This project tests the **live-event logic and the clients' reaction to it**. Some things a real streaming product must test are out of scope, either because they need paid services or hardware, or because they would not show different SDET skills. Each one is listed here with what the project does instead.

| Out of scope | Why | What we do instead |
|---|---|---|
| **Real video decoding, DRM and adaptive bitrate** | Needs licensed content, DRM licence servers and player SDKs, none of them free. It is also the video team's area, not the live-events area. | The player is a stub that reports states (`playing`, `ad`, `buffering`, `paused`). live-sim drives these states so tests cover how overlays, polls and focus react to them. |
| **Real TV hardware and other TV operating systems** | No TV devices or vendor SDKs, and no free device labs for them. | tv-web runs in Chromium at 1920×1080 with D-pad input only (arrow keys, Enter, Back), no mouse. Focus and accessibility checks cover what a TV user can and cannot reach. |
| **Real device farms** | Paid services. | Android: emulators on the Windows dev machine and on GitHub runners, on more than one API level nightly. iOS: simulators on GitHub's macOS runner. Device-specific gaps are recorded in the risk register. |
| **Real scale (millions of voters)** | Needs paid infrastructure; free runners cannot generate or absorb that load. | Burst tests at the scale a free runner allows, aimed at **correctness under concurrency** (each vote counted once, tallies match the log), plus unit tests on the counting and dedupe logic. Results are reported as "behaviour under burst", not as capacity claims. |
| **A Pact broker, can-i-deploy and per-environment contract versions** | There are no deployed environments to record, and a hosted broker is a paid or self-run service. | Pacts are committed in `contracts/pacts`; each provider's tests verify every pact in that folder on every run, and `npm run contracts:compat` holds one contract version with a changelog (ADR 0013). The HTTP side is described by generated JSON Schemas and worked examples, not by an OpenAPI document. |
| **Production telemetry** | There is no production. | Tests check that clients **emit** the right events (captured by a fake collector), and `metrics/` reports on CI data: flake rate, retries, quarantine age, coverage per platform. |

If any of these moves into scope later, it gets an ADR in `docs/adr/` and new entries in the risk register.
