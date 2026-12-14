package org.matchday.live

/** Release build: always the default graph. There is no test hook here (see the debug source set). */
object AppGraphs {
    fun current(): AppGraph = AppGraph()
}
