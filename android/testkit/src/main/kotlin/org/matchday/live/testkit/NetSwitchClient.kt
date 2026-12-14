package org.matchday.live.testkit

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class ProxyState(
    val name: String,
    val up: Boolean,
    val open: Int,
    val accepted: Int,
    val refused: Int,
)

/**
 * Cuts and restores the member's network through the net-switch control server
 * (tools/net-switch; from the emulator at http://10.0.2.2:5900). DOWN destroys
 * every open connection through the live-sim and vote-service proxies and
 * refuses new ones; UP lets them through again.
 */
class NetSwitchClient(
    private val controlUrl: String,
    log: (ControlCall) -> Unit = {},
) {
    private val http = Http(log)

    fun down(): List<ProxyState> = call("POST", "/down")

    fun up(): List<ProxyState> = call("POST", "/up")

    fun state(): List<ProxyState> = call("GET", "/state")

    private fun call(
        method: String,
        path: String,
    ): List<ProxyState> =
        Json.parseToJsonElement(http.call(method, controlUrl + path)).jsonArray.map {
            val p = it.jsonObject
            ProxyState(
                p.getValue("name").jsonPrimitive.content,
                p.getValue("up").jsonPrimitive.boolean,
                p.getValue("open").jsonPrimitive.int,
                p.getValue("accepted").jsonPrimitive.int,
                p.getValue("refused").jsonPrimitive.int,
            )
        }
}

/**
 * Tracks live-sim's virtual time for one session: scenario steps say "at
 * t+N ms" (absolute), while POST /control/advance takes a delta.
 */
class VirtualTimeline(
    startMs: Long = 0,
) {
    var now: Long = startMs
        private set

    /** The delta to advance to [atMs]; time never goes back. */
    fun deltaTo(atMs: Long): Long {
        require(atMs >= now) { "cannot advance to t+${atMs}ms: the virtual clock is already at t+${now}ms" }
        val delta = atMs - now
        now = atMs
        return delta
    }
}
