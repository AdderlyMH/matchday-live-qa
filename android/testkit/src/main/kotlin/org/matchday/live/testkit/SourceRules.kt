package org.matchday.live.testkit

import java.io.File

/**
 * Checks the name rule of test-plan/FORMAT.md for Android scenario tests: a
 * test whose method name starts with a scenario id (VOTE_003_…) carries
 * @Scenario("VOTE-003") with the same id, every @Scenario test's name starts
 * with its id, and the scenario exists and lists android.
 */
object ScenarioNames {
    private val nameId = Regex("^([A-Z]{2,6})_(\\d{3})_")
    private val annotation = Regex("""@Scenario\("([^"]*)"\)""")
    private val function = Regex("""^\s*fun\s+`?([A-Za-z0-9_]+)`?\s*\(""")

    /** `@Test` or `@org.junit.Test` (a fully qualified annotation was missed once). */
    private val testAnnotation = Regex("""^\s*@(org\.junit\.)?Test\b""")

    /** Problems in [files] (path to source text), given each scenario id's platforms. */
    fun check(
        files: Map<String, String>,
        scenarios: Map<String, List<String>>,
    ): List<String> {
        val problems = mutableListOf<String>()
        for ((path, text) in files.toSortedMap()) {
            val lines = text.lines()
            lines.forEachIndexed { index, line ->
                val name = function.find(line)?.groupValues?.get(1) ?: return@forEachIndexed
                // Annotations are the lines right above the function (and blank or comment lines).
                val above =
                    lines
                        .subList(0, index)
                        .asReversed()
                        .takeWhile { it.trim().startsWith("@") || it.isBlank() || it.trim().startsWith("//") }
                        .filter { it.isNotBlank() }
                if (above.none { testAnnotation.containsMatchIn(it) }) return@forEachIndexed
                val where = "$path:${index + 1} $name"
                val annotated = above.firstNotNullOfOrNull { annotation.find(it)?.groupValues?.get(1) }
                val fromName = nameId.find(name)?.let { "${it.groupValues[1]}-${it.groupValues[2]}" }
                when {
                    annotated == null && fromName != null -> {
                        problems += "$where: the name says $fromName but there is no @Scenario annotation"
                    }

                    annotated != null && fromName == null -> {
                        problems +=
                            "$where: @Scenario(\"$annotated\") but the name does not start with ${annotated.replace(
                                '-',
                                '_',
                            )}_"
                    }

                    annotated != null && annotated != fromName -> {
                        problems += "$where: @Scenario(\"$annotated\") but the name says $fromName"
                    }

                    annotated != null && annotated !in scenarios -> {
                        problems += "$where: $annotated is not in test-plan/scenarios"
                    }

                    annotated != null && "android" !in scenarios.getValue(annotated) -> {
                        problems += "$where: $annotated does not list android"
                    }
                }
            }
        }
        return problems
    }

    /** Reads `id` and `platforms: [..]` from each scenario YAML (the two fields this check needs). */
    fun readScenarios(dir: File): Map<String, List<String>> =
        dir
            .listFiles { f -> f.extension == "yaml" }
            .orEmpty()
            .associate { file ->
                val text = file.readText()
                val id = Regex("""(?m)^id:\s*(\S+)""").find(text)?.groupValues?.get(1) ?: file.nameWithoutExtension
                val platforms =
                    Regex("""(?m)^platforms:\s*\[([^\]]*)]""")
                        .find(text)
                        ?.groupValues
                        ?.get(1)
                        ?.split(',')
                        ?.map { it.trim() }
                        .orEmpty()
                id to platforms
            }

    /** How many functions in [files] are scenario tests (for the OK line). */
    fun count(files: Map<String, String>): Int = files.values.sumOf { annotation.findAll(it).count() }
}

/** Finds fixed sleeps (CLAUDE.md rule 4): Thread.sleep, SystemClock.sleep and delay( in test sources. */
object NoFixedSleeps {
    private val banned =
        listOf(
            Regex("""\bThread\.sleep\b""") to "Thread.sleep",
            Regex("""\bSystemClock\.sleep\b""") to "SystemClock.sleep",
            Regex("""(?<![\w.])delay\(""") to "delay(",
        )

    fun check(files: Map<String, String>): List<String> =
        files.toSortedMap().flatMap { (path, text) ->
            text.lines().flatMapIndexed { index, raw ->
                val line = raw.substringBefore("//")
                banned.filter { it.first.containsMatchIn(line) }.map { "$path:${index + 1} ${it.second}" }
            }
        }
}

/** Command line for the Gradle tasks verifyScenarioNames and verifyNoFixedSleeps. */
object SourceRules {
    private fun sources(dir: File): Map<String, String> =
        dir
            .walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .associate { it.relativeTo(dir).invariantSeparatorsPath to it.readText() }

    /** `names <androidTest dir> <scenarios dir>` or `sleeps <dir>...`. Returns the exit code. */
    fun run(
        args: Array<String>,
        print: (String) -> Unit,
    ): Int =
        when (args.firstOrNull()) {
            "names" -> {
                val files = sources(File(args[1]))
                val problems = ScenarioNames.check(files, ScenarioNames.readScenarios(File(args[2])))
                problems.forEach { print("verifyScenarioNames: $it") }
                if (problems.isEmpty()) print("verifyScenarioNames: OK (${ScenarioNames.count(files)} scenario tests)")
                if (problems.isEmpty()) 0 else 1
            }

            "sleeps" -> {
                val problems = args.drop(1).flatMap { NoFixedSleeps.check(sources(File(it))) }
                problems.forEach { print("verifyNoFixedSleeps: $it (CLAUDE.md rule 4: wait on a condition)") }
                if (problems.isEmpty()) print("verifyNoFixedSleeps: OK")
                if (problems.isEmpty()) 0 else 1
            }

            else -> {
                print("usage: names <test sources> <scenarios> | sleeps <dir>...")
                2
            }
        }

    @JvmStatic
    fun main(args: Array<String>) {
        val code = run(args) { println(it) }
        if (code != 0) throw IllegalStateException("source rules failed (exit $code): see the lines above")
    }
}
