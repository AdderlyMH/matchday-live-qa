package org.matchday.live.core.support

import au.com.dius.pact.consumer.MockServer
import au.com.dius.pact.consumer.PactTestExecutionContext
import au.com.dius.pact.consumer.PactTestRun
import au.com.dius.pact.consumer.PactVerificationResult
import au.com.dius.pact.consumer.dsl.DslPart
import au.com.dius.pact.consumer.dsl.HttpInteractionBuilder
import au.com.dius.pact.consumer.dsl.PactBuilder
import au.com.dius.pact.consumer.model.MockProviderConfig
import au.com.dius.pact.consumer.runConsumerTest
import au.com.dius.pact.core.model.Consumer
import au.com.dius.pact.core.model.Interaction
import au.com.dius.pact.core.model.PactSpecVersion
import au.com.dius.pact.core.model.Provider
import au.com.dius.pact.core.model.V4Interaction
import au.com.dius.pact.core.model.V4Pact
import java.io.File
import java.util.TreeMap

/**
 * Android's consumer pacts (ADR 0013, phase 5B), written with Pact JVM, the
 * official JVM implementation.
 *
 * Each test declares ONE interaction, runs it through :core's real code, and
 * the interaction is recorded only when the test's assertions pass. [write]
 * puts every recorded interaction in `contracts/pacts/android-<provider>.json`,
 * from scratch (a removed interaction does not linger), sorted by
 * description, so two runs give byte-identical files.
 */
class ConsumerPact(
    private val provider: String,
) {
    private val recorded = TreeMap<String, V4Interaction>()

    /** A message the provider sends. [check] gets it as the client receives it: JSON text. */
    fun message(
        description: String,
        state: String,
        params: Map<String, Any?> = emptyMap(),
        body: DslPart,
        check: (String) -> Unit,
    ) {
        val pact =
            builder()
                .expectsToReceiveMessageInteraction(description) {
                    it.state(state, params).withContents { contents -> contents.withContent(body) }
                }.toPact()
        val interaction = pact.interactions.single() as V4Interaction.AsynchronousMessage
        check(interaction.contents.contents.valueAsString())
        record(description, interaction)
    }

    /** An HTTP call. Pact JVM's mock server answers it at the base URL [check] gets. */
    fun http(
        description: String,
        state: String,
        params: Map<String, Any?> = emptyMap(),
        interaction: (HttpInteractionBuilder) -> HttpInteractionBuilder,
        check: (baseUrl: String) -> Unit,
    ) {
        val pact =
            builder()
                .expectsToReceiveHttpInteraction(description) { interaction(it.state(state, params)) }
                .toPact()
        val result =
            runConsumerTest(
                pact,
                MockProviderConfig.createDefault(PactSpecVersion.V4),
                object : PactTestRun<Unit> {
                    override fun run(
                        mockServer: MockServer,
                        context: PactTestExecutionContext?,
                    ) = check(mockServer.getUrl())
                },
            )
        when (result) {
            is PactVerificationResult.Ok -> record(description, pact.interactions.single() as V4Interaction)
            is PactVerificationResult.Error -> throw result.error
            else -> throw AssertionError("$description: ${result.getDescription()}")
        }
    }

    private fun builder() = PactBuilder(CONSUMER, provider, PactSpecVersion.V4)

    private fun record(
        description: String,
        interaction: V4Interaction,
    ) {
        check(recorded.put(description, interaction) == null) { "two interactions are described \"$description\"" }
    }

    /** Writes the pact. Returns the file. */
    fun write(dir: File = pactDir()): File {
        val file = File(dir, "$CONSUMER-$provider.json")
        file.delete()
        val pact = V4Pact(Consumer(CONSUMER), Provider(provider), recorded.values.toMutableList<Interaction>())
        pact.write(dir.path, PactSpecVersion.V4)
        // Pact JVM writes LF inside the file but ends it with the platform's line separator
        // (CRLF on Windows): one ending everywhere, so the file is byte-identical on every OS.
        file.writeText(file.readText().replace("\r\n", "\n"))
        return file
    }

    companion object {
        const val CONSUMER = "android"

        /** contracts/pacts, from build.gradle.kts (matchday.pactDir). */
        fun pactDir(): File = File(System.getProperty("matchday.pactDir") ?: error("matchday.pactDir is not set (core/build.gradle.kts)"))
    }
}
