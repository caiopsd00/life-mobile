package expo.modules.lifealarm

import org.json.JSONObject

private fun alarm(id: String, at: Long) = JSONObject().put("id", id).put("source", id).put("at", at).put("mode", "alarm")

fun main() {
    val first = alarm("first", 100L).put("ringMinutes", 3).put("snooze", 7)
    val second = alarm("second", 100L)
    val third = alarm("third", 100L)
    val fourth = alarm("fourth", 400L)
    val sources = JSONObject().put("first", "v1").put("second", "v1").put("third", "v1").put("fourth", "v1")
    val turns = AlarmTurns()
    turns.replace(listOf(fourth, first, second, third), sources, JSONObject(), 0, 0)
    turns.collect("alarm", 300L)

    // First interruption between the broadcast and the service starting.
    var recovered = AlarmTurns(JSONObject(turns.encode().toString()))
    val current = RingingAlarm(checkNotNull(recovered.selectAlarm(300L)))
    check(current.id == "first" && current.ringMillis == 180_000L)
    check(recovered.presented(current.job))

    // Second interruption while the first of three simultaneous turns is ringing.
    recovered = AlarmTurns(JSONObject(recovered.encode().toString()))
    check(recovered.selectAlarm(1_000L)?.getString("id") == "first")
    check(recovered.selectAlarm(1_000L)?.getLong(RING_UNTIL) == 180_300L)
    recovered.replace(listOf(fourth), sources, JSONObject(), 1_000L, 0)
    check(recovered.finish(current.job, 181_000L, snooze = true))
    check(!recovered.finish(current.job, 181_000L, snooze = true))

    recovered = AlarmTurns(JSONObject(recovered.encode().toString()))
    check(recovered.jobs.single { it.optBoolean("snoozed") }.getLong("at") == 601_000L)
    for (id in listOf("second", "third")) {
        val next = checkNotNull(recovered.selectAlarm(181_001L))
        check(next.getString("id") == id)
        check(recovered.finish(next, 181_002L, snooze = false))
    }
    check(recovered.selectAlarm(181_003L) == null)
    recovered.collect("alarm", 181_003L)
    val last = checkNotNull(recovered.selectAlarm(181_003L))
    check(last.getString("id") == "fourth")
    check(recovered.finish(last, 181_004L, snooze = false))

    // Retrying the same snapshot cannot resurrect a completed turn. Editing an
    // alarm's timing can discard an older snooze without disturbing other turns.
    sources.put("first", "v2")
    recovered.replace(listOf(first), sources, JSONObject(), 181_003L, 0)
    check(recovered.jobs.isEmpty())
    println("Fila persistente: recuperação, ordem, soneca e deduplicação OK")
}
