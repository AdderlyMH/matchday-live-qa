package org.matchday.live.core

import kotlinx.serialization.json.JsonObject
import org.junit.Test
import org.matchday.live.core.support.Msg
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.VoteMsg
import org.matchday.live.core.support.accepted
import org.matchday.live.core.support.event
import org.matchday.live.core.support.flagOff
import org.matchday.live.core.support.goal
import org.matchday.live.core.support.payloadOf
import org.matchday.live.core.support.pollsJson
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MessagesTest {
    @Test
    fun `parses a snapshot with and without reset`() {
        assertEquals(LiveMessage.SnapshotMessage(snapshot(), reset = false), parseLiveMessage(Msg.snapshot()))
        val reset = assertIs<LiveMessage.SnapshotMessage>(parseLiveMessage(Msg.snapshot(reset = true)))
        assertTrue(reset.reset)
        assertEquals(1, reset.snapshot.run)
        assertEquals("half_time", reset.snapshot.match.period)
        assertEquals(Score(1, 0), reset.snapshot.match.score)
        assertEquals(mapOf("polls.enabled" to true), reset.snapshot.flags)
    }

    @Test
    fun `parses resumed and event messages`() {
        assertEquals(LiveMessage.Resumed(7, 2), parseLiveMessage(Msg.resumed(7, 2)))
        assertEquals(LiveMessage.Event(goal(3, "home")), parseLiveMessage(Msg.event(goal(3, "home"))))
    }

    @Test
    fun `R-02 a wall-clock run id beyond 32 bits parses exactly in a snapshot and in resumed`() {
        // live-sim's run ids are wall-clock ms since phase 6A (docs/adr/0014): 13 digits.
        val run = 1_797_000_005_000L
        val text = Msg.snapshot(snapshotJson(lastSeq = 4)).replace("\"run\":1,", "\"run\":$run,")
        val parsed = assertIs<LiveMessage.SnapshotMessage>(parseLiveMessage(text))
        assertEquals(run, parsed.snapshot.run)
        val resumed = assertIs<LiveMessage.Resumed>(parseLiveMessage("""{"type":"resumed","from_seq":3,"run":$run}"""))
        assertEquals(run, resumed.run)
    }

    @Test
    fun `R-08 unknown fields are ignored at every level`() {
        val text =
            """{"type":"event","trace":"x","event":{"id":"evt-0001","seq":1,"at":0,"type":"ad_break_end","payload":{},"source":"studio-2"}}"""
        assertEquals(LiveMessage.Event(event(1, "ad_break_end")), parseLiveMessage(text))
        val snap = snapshotJson().toString().replace("\"run\":1", "\"run\":1,\"weather\":\"rain\"")
        assertEquals(LiveMessage.SnapshotMessage(snapshot()), parseLiveMessage("""{"type":"snapshot","snapshot":$snap}"""))
    }

    @Test
    fun `R-08 an event with an unknown type still parses (its seq counts) and a missing payload is empty`() {
        val text = """{"type":"event","event":{"id":"evt-0009","seq":9,"at":5,"type":"var_check"}}"""
        assertEquals(LiveMessage.Event(event(9, "var_check", at = 5)), parseLiveMessage(text))
    }

    @Test
    fun `R-08 a new period value or a non-boolean flag does not break the snapshot`() {
        val json = snapshotJson(period = "extra_time", flags = mapOf("polls.enabled" to true, "overlay.theme" to "dark", "x" to 1))
        val parsed = assertIs<LiveMessage.SnapshotMessage>(parseLiveMessage(Msg.snapshot(json)))
        assertEquals("extra_time", parsed.snapshot.match.period)
        assertEquals(mapOf("polls.enabled" to true), parsed.snapshot.flags)
    }

    @Test
    fun `R-08 garbage, unknown types and invalid values are ignored as null and never thrown`() {
        val bad =
            listOf(
                "{oops",
                """{"type":"heartbeat"}""",
                """{"hello":1}""",
                "[]",
                "\"text\"",
                """{"type":5}""",
                """{"type":"event","event":{"id":"evt-1","at":0,"type":"goal"}}""",
                """{"type":"event","event":{"id":"evt-1","seq":0,"at":0,"type":"goal"}}""",
                """{"type":"event","event":{"id":"evt-1","seq":1,"at":0,"type":"goal","payload":null}}""",
                """{"type":"snapshot","snapshot":{"last_seq":0}}""",
                """{"type":"snapshot","snapshot":${snapshotJson(run = 0)}}""",
                """{"type":"snapshot","snapshot":${snapshotJson(lastSeq = -1)}}""",
                """{"type":"snapshot","snapshot":${snapshotJson(home = -1)}}""",
                """{"type":"snapshot","snapshot":${snapshotJson(away = -2)}}""",
                """{"type":"resumed","from_seq":1,"run":0}""",
                """{"type":"resumed","from_seq":-1,"run":1}""",
            )
        bad.forEach { assertNull(parseLiveMessage(it), it) }
    }

    @Test
    fun `R-08 toKnownEvent types known events and returns null for unknown types or bad payloads`() {
        val g = goal(1, "away", "K. Ostrander")
        assertEquals(KnownEvent.Goal(g, Side.AWAY, "K. Ostrander"), toKnownEvent(g))
        val extra = event(1, "goal", payloadOf("team" to "home", "extra" to 1))
        assertEquals(KnownEvent.Goal(extra, Side.HOME, null), toKnownEvent(extra))
        assertNull(toKnownEvent(event(1, "goal", payloadOf("team" to "neutral"))))
        assertNull(toKnownEvent(event(1, "goal", payloadOf("team" to "home", "scorer" to 7))))
        assertNull(toKnownEvent(event(1, "goal", payloadOf("team" to 1))))
        assertNull(toKnownEvent(event(1, "poll_open")))
        assertNull(toKnownEvent(event(1, "poll_close", payloadOf("poll_id" to 3))))
        assertEquals(KnownEvent.FlagChange(flagOff(1), "polls.enabled", false), toKnownEvent(flagOff(1)))
        assertNull(toKnownEvent(event(1, "flag_change", payloadOf("name" to "polls.enabled", "enabled" to "no"))))
        assertNull(toKnownEvent(event(1, "flag_change", payloadOf("enabled" to true))))
        assertNull(toKnownEvent(event(1, "var_check")))
        val simple =
            mapOf(
                "match_start" to KnownEvent.MatchStart::class,
                "half_time" to KnownEvent.HalfTime::class,
                "match_resume" to KnownEvent.MatchResume::class,
                "match_end" to KnownEvent.MatchEnd::class,
                "ad_break_start" to KnownEvent.AdBreakStart::class,
                "ad_break_end" to KnownEvent.AdBreakEnd::class,
            )
        simple.forEach { (type, kind) -> assertEquals(kind, toKnownEvent(event(1, type))!!::class, type) }
    }

    @Test
    fun `parses tally_snapshot, poll_state and tally`() {
        val tally = VoteMsg.tallyJson()
        assertEquals(
            VoteMessage.TallySnapshot(listOf(PollTallyWire("poll-1", "open", mapOf("option-a" to 1), 1, 1))),
            parseVoteMessage(VoteMsg.tallySnapshot(tally)),
        )
        assertEquals(VoteMessage.PollState("poll-1", "closed", 4), parseVoteMessage(VoteMsg.pollState("poll-1", "closed", 4)))
        assertEquals(
            VoteMessage.Tally("poll-1", mapOf("option-b" to 2), 2, 2, true),
            parseVoteMessage(VoteMsg.tally("poll-1", mapOf("option-b" to 2), 2, final = true)),
        )
    }

    @Test
    fun `R-08 unknown vote messages, unknown fields, bad values and garbage are null`() {
        assertNull(parseVoteMessage("""{"type":"leaderboard","rows":[]}"""))
        assertNull(parseVoteMessage("nope"))
        assertNull(parseVoteMessage("""{"type":"tally","poll_id":"p"}"""))
        assertNull(parseVoteMessage("""{"type":"tally","poll_id":"p","counts":{"a":-1},"total":0,"version":1}"""))
        assertNull(parseVoteMessage("""{"type":"tally","poll_id":"p","counts":{},"total":-1,"version":1}"""))
        assertNull(parseVoteMessage("""{"type":"tally","poll_id":"p","counts":{},"total":0,"version":-1}"""))
        assertNull(parseVoteMessage("""{"type":"poll_state","poll_id":"p","state":"open","version":-1}"""))
        assertNull(parseVoteMessage(VoteMsg.tallySnapshot(VoteMsg.tallyJson(total = -1))))
        val withRegion = VoteMsg.tally("poll-1", mapOf("option-a" to 1), 1).replace("}$".toRegex(), ",\"region\":\"eu\"}")
        assertEquals(VoteMessage.Tally("poll-1", mapOf("option-a" to 1), 1, 1, null), parseVoteMessage(withRegion))
    }

    @Test
    fun `R-08 GET polls keeps every valid poll and drops a poll with a bad shape`() {
        assertEquals(listOf(POLL_1), parsePollsResponse(pollsJson(POLL_1)))
        val mixed =
            pollsJson(POLL_1).replace("]}", ",{\"id\":\"poll-2\"},{\"id\":\"p3\",\"question\":\"q\",\"options\":[],\"duration_ms\":5}]}")
        assertEquals(listOf(POLL_1), parsePollsResponse(mixed))
        val zero = pollsJson(POLL_1.copy(durationMs = 0))
        assertEquals(emptyList(), parsePollsResponse(zero))
        assertNull(parsePollsResponse("""{"nope":true}"""))
        assertNull(parsePollsResponse("[]"))
        assertNull(parsePollsResponse(null))
    }

    @Test
    fun `GET time parses and rejects a bad answer`() {
        assertEquals(TimeResponse(5, true, "realtime"), parseTimeResponse("""{"virtual_ms":5,"running":true,"mode":"realtime","x":1}"""))
        assertNull(parseTimeResponse("""{"virtual_ms":"soon"}"""))
        assertNull(parseTimeResponse(null))
    }

    @Test
    fun `vote accepted and error bodies`() {
        assertEquals(VoteAccepted("vote-1", "poll-1", "member-a", "option-b", 2), parseVoteAccepted(accepted("option-b")))
        assertNull(parseVoteAccepted("{}"))
        assertNull(parseVoteAccepted(null))
        assertNull(parseVoteAccepted(accepted("option-b").replace("\"accepted_at_seq\":2", "\"accepted_at_seq\":-1")))
        assertEquals(ErrorBody("already_voted", "option-a"), parseErrorBody("""{"error":"already_voted","option_id":"option-a"}"""))
        assertNull(parseErrorBody("boom"))
        assertNull(parseErrorBody(null))
    }

    @Test
    fun `an event payload that is not an object makes the message unreadable`() {
        assertNull(parseLiveMessage("""{"type":"event","event":{"id":"e","seq":1,"at":0,"type":"goal","payload":[1]}}"""))
        assertEquals(JsonObject(emptyMap()), event(1, "x").payload)
    }
}
