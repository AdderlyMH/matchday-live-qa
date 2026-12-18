package org.matchday.live.e2e.harness

/**
 * Where the instrumented tests find the stack. The emulator reaches the host's
 * 127.0.0.1 as 10.0.2.2, so nothing on the host binds anything else:
 * - live-sim :4000 and vote-service :4100 (npm run compose:up): the test's own
 *   control calls go here directly, so the network switch never cuts them;
 * - the net-switch proxies :5000 (live-sim) and :5100 (vote-service) and its
 *   control :5900 (npm run net-switch): the app talks through the proxies.
 */
object Env {
    const val HOST = "10.0.2.2"
    const val LIVE_SIM_URL = "http://$HOST:4000"
    const val VOTE_URL = "http://$HOST:4100"
    const val APP_LIVE_URL = "http://$HOST:5000"
    const val APP_VOTE_URL = "http://$HOST:5100"
    const val NET_SWITCH_URL = "http://$HOST:5900"

    /** Bounds a hang only: every wait is on a condition and ends as soon as it holds. */
    const val WAIT_MS = 20_000L

    /**
     * Bounds the wait for the app to reconnect after the network comes back UP.
     * A WebSocket connect started while the network was DOWN can hang until
     * OkHttp's 10 s connect timeout (the emulator's user-mode NAT sometimes never
     * answers it: measured in phase 3C, docs/adr/0009), then the app retries
     * after its backoff (at most 5 s, ADR 0007) and the handshake takes about
     * 0.5 s: about 15.5 s in the worst case, so 30 s only bounds a hang.
     */
    const val RECONNECT_WAIT_MS = 30_000L

    const val VOTE_003 = "vote-003-poll-on-ad-break-end"
    const val FULL_MATCH = "full-match-demo"
    const val POLL_DURING_AD = "poll-during-ad-break"
    const val PARITY_001 = "parity-001-overlay-flip-mid-ad"
}
