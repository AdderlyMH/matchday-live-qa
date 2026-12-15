package org.matchday.live.e2e.harness

/**
 * The shared scenario a test implements (test-plan/scenarios/<id>.yaml). The
 * method name must start with the same id (VOTE_003_…); the Gradle task
 * verifyScenarioNames checks that they agree and that every scenario test is
 * annotated. plan-check reads only the method name from the JUnit XML.
 */
@Target(AnnotationTarget.FUNCTION)
@Retention(AnnotationRetention.RUNTIME)
annotation class Scenario(
    val id: String,
)
