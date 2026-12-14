package org.matchday.live

/**
 * Debug build only: the test hook. An instrumented test sets [override]
 * before it launches MainActivity, and clears it afterwards. The release
 * source set has an AppGraphs without this hook, so a release build always
 * uses the default graph.
 */
object AppGraphs {
    @Volatile
    var override: AppGraph? = null

    fun current(): AppGraph = override ?: AppGraph()
}
