package expo.modules.lifealarm

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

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
    check(recovered.activeForScreen(current.commandKey, 1_000L)?.getString("id") == "first")
    check(recovered.activeForScreen(current.commandKey, 180_300L) == null)
    check(recovered.activeForScreen("second:100", 1_000L) == null)
    check(recovered.activeForScreen("first:99", 1_000L) == null)
    check(recovered.presented(current.job))

    // Second interruption while the first of three simultaneous turns is ringing.
    recovered = AlarmTurns(JSONObject(recovered.encode().toString()))
    check(recovered.selectAlarm(1_000L)?.getString("id") == "first")
    check(recovered.selectAlarm(1_000L)?.getLong(RING_UNTIL) == 180_300L)
    recovered.replace(listOf(fourth), sources, JSONObject(), 1_000L, 0)
    check(recovered.finish(current.job, 181_000L, snooze = true)?.snoozed?.getLong("at") == 601_000L)
    check(recovered.finish(current.job, 181_000L, snooze = true) == null)
    check(recovered.activeForScreen(current.commandKey, 181_001L) == null)

    recovered = AlarmTurns(JSONObject(recovered.encode().toString()))
    check(recovered.jobs.single { it.optBoolean("snoozed") }.getLong("at") == 601_000L)
    for (id in listOf("second", "third")) {
        val next = checkNotNull(recovered.selectAlarm(181_001L))
        check(next.getString("id") == id)
        check(recovered.finish(next, 181_002L, snooze = false) != null)
    }
    check(recovered.selectAlarm(181_003L) == null)
    recovered.collect("alarm", 181_003L)
    val last = checkNotNull(recovered.selectAlarm(181_003L))
    check(last.getString("id") == "fourth")
    check(recovered.finish(last, 181_004L, snooze = false) != null)

    // Retrying the same snapshot cannot resurrect a completed turn. Editing an
    // alarm's timing can discard an older snooze without disturbing other turns.
    sources.put("first", "v2")
    recovered.replace(listOf(first), sources, JSONObject(), 181_003L, 0)
    check(recovered.jobs.isEmpty())
    val reminders = AlarmTurns()
    val overdue = alarm("reminder", 100L).put("mode", "notification")
    val pending = alarm("pending-reminder", 100L).put("mode", "notification")
    reminders.replace(listOf(first, overdue, pending), sources, JSONObject(), 0, 0)
    reminders.collect("alarm", 200L)
    reminders.collect("notification", 200L)
    check(reminders.finishReminders(listOf(overdue, first), 200L))
    check(!reminders.finishReminders(listOf(overdue), 200L))
    check(reminders.waiting("notification").single().getString("id") == "pending-reminder")
    check(reminders.selectAlarm(200L)?.getString("id") == "first")
    val actionFirst = alarm("first", 100L)
    val actionSecond = alarm("second", 100L)
    val nextDay = alarm("tomorrow", 86_400_100L).put("source", "first")
    val actions = AlarmTurns()
    actions.replace(listOf(actionFirst, actionSecond, nextDay), sources, JSONObject(), 0L, 0L)
    check(!actions.dismissPending("first", 99L, snoozed = false, now = 50L))
    check(actions.dismissPending("first", 100L, snoozed = false, now = 50L))
    val afterRestart = AlarmTurns(JSONObject(actions.encode().toString()))
    check(afterRestart.dispensed(50L).single().getString("source") == "first")
    afterRestart.replace(listOf(actionFirst, actionSecond, nextDay), sources, JSONObject(), 60L, 0L)
    check(afterRestart.jobs.map { it.getString("id") } == listOf("second", "tomorrow"))
    check(afterRestart.restoreDispensed("first", 70L))
    afterRestart.replace(listOf(actionFirst, actionSecond, nextDay), sources, JSONObject(), 70L, 0L)
    check(afterRestart.pendingAlarm("first", 100L, snoozed = false) != null)
    afterRestart.collect(ALARM, 101L)
    check(!afterRestart.dismissPending("first", 100L, snoozed = false, now = 102L))
    val snooze = checkNotNull(afterRestart.finish(actionFirst, 102L, snooze = true)?.snoozed)
    val snoozeId = snooze.getString("id")
    val snoozeAt = snooze.getLong("at")
    check(!afterRestart.dismissPending(snoozeId, snoozeAt, snoozed = false, now = 103L))
    check(afterRestart.dismissPending(snoozeId, snoozeAt, snoozed = true, now = 103L))
    check(afterRestart.pendingAlarm("tomorrow", 86_400_100L, snoozed = false) != null)
    check(afterRestart.snoozes(103L).isEmpty())
    val zone = TimeZone.getTimeZone("America/Sao_Paulo")
    fun format(pattern: String) = SimpleDateFormat(pattern, Locale.ROOT).apply { timeZone = zone }
    val full = format("yyyy-MM-dd HH:mm")
    val stamp = checkNotNull(full.parse("2026-12-10 12:00"))
    fun display(details: JSONObject) = agendaReminderText(details, stamp, format("HH:mm"), format("dd/MM"))
    fun timed(start: String, end: String) = JSONObject()
        .put("start", checkNotNull(full.parse(start)).time).put("end", checkNotNull(full.parse(end)).time)
    check(display(timed("2026-12-10 16:00", "2026-12-10 17:10")) == "16:00 – 17:10")
    check(display(timed("2026-12-11 16:00", "2026-12-11 17:10")) == "11/12 · 16:00 – 17:10")
    check(display(timed("2026-12-10 22:00", "2026-12-11 02:00")) == "10/12 às 22:00 – 11/12 às 02:00")
    val allDay = JSONObject().put("first", "2026-12-10").put("last", "2026-12-10")
    check(display(JSONObject().put("allDay", allDay)) == "Dia inteiro")
    allDay.put("last", "2026-12-11")
    check(display(JSONObject().put("allDay", allDay)) == "10/12 – 11/12 · Dia inteiro")
    check(display(JSONObject()) == null)
    println("Horários e datas de lembretes OK")
    println("Fila persistente: recuperação, ordem, soneca, deduplicação e lembretes em lote OK")
}
