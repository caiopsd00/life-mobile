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
    // Snoozes return together: each ringing alarm brings the snoozed ones, the snooze counts from
    // the latest snooze, and mixed snooze lengths use the app's default. Notifications bring nothing.
    val minute = 60_000L
    fun grouped(id: String, at: Long, snooze: Int) = alarm(id, at).put("snooze", snooze).put(GROUP_SNOOZE, 7)
    val groupSources = JSONObject().put("seven", "v1").put("sevenOne", "v1").put("later", "v1").put("note", "v1")
    val group = AlarmTurns()
    group.replace(listOf(grouped("seven", 0L, 10), grouped("sevenOne", minute, 5), grouped("later", 5 * minute, 10),
        alarm("note", 4 * minute).put("mode", "notification")), groupSources, JSONObject(), 0L, 0L)
    group.collect(ALARM, 0L)
    val firstSnooze = checkNotNull(group.finish(checkNotNull(group.selectAlarm(0L)), 30_000L, snooze = true))
    check(firstSnooze.snoozed?.getLong("at") == 30_000L + 10 * minute && firstSnooze.minutes == 10)
    // The closing screen names the action and the alarm.
    check(closingMessage("Academia", true, firstSnooze) { "07:20" } == ("Soneca de 10 minutos ativada" to "Academia · volta às 07:20"))
    check(closingMessage("", false, null) { "" } == ("Despertador desativado" to "Despertador"))
    check(closingMessage("Academia", true, AlarmFinish(null)) { "" }.first == "Soneca não agendada")
    check(listOf(1, 60, 90, 120).map(::snoozeLength) == listOf("1 minuto", "1 hora", "1 h 30 min", "2 horas"))
    group.collect(ALARM, minute)
    check(group.waiting(ALARM).map { it.getString("source") } == listOf("sevenOne", "seven"))
    check(group.finish(checkNotNull(group.selectAlarm(minute)), minute + 10_000L, snooze = true)?.snoozed?.getLong("at") == 6 * minute + 10_000L)
    check(group.finish(checkNotNull(group.selectAlarm(minute + 20_000L)), minute + 20_000L, snooze = true) != null)
    check(group.snoozes(minute + 20_000L).map { it.getLong("at") } == listOf(8 * minute + 20_000L, 8 * minute + 20_000L))
    group.collect("notification", 4 * minute)
    check(group.snoozes(4 * minute).size == 2)
    group.collect(ALARM, 5 * minute)
    check(group.snoozes(5 * minute).isEmpty())
    check(group.waiting(ALARM).map { it.getString("source") } == listOf("later", "sevenOne", "seven"))
    // Dismissing the snoozes pulled forward records when they rang, not the snooze time they had.
    for (step in 0L..2L) check(group.finish(checkNotNull(group.selectAlarm(5 * minute + step)), 5 * minute + step, snooze = false) != null)
    check(group.dismissals().all { it.getLong("at") <= 5 * minute + 2 })
    println("Sonecas sincronizadas OK")

    // Dismissals are listed newest first; each new one clears those older than 12 hours.
    val hour = 60 * minute
    val history = AlarmTurns()
    history.replace(listOf(alarm("old", 0L), alarm("ringing", 13 * hour), alarm("upcoming", 20 * hour)), groupSources
        .put("old", "v1").put("ringing", "v1").put("upcoming", "v1"), JSONObject(), 0L, 0L)
    history.collect(ALARM, 0L)
    check(history.finish(checkNotNull(history.selectAlarm(0L)), minute, snooze = false) != null)
    history.collect(ALARM, 13 * hour)
    check(history.finish(checkNotNull(history.selectAlarm(13 * hour)), 13 * hour + minute, snooze = false) != null)
    check(history.dismissals().map { it.getString("source") } == listOf("ringing"))
    check(history.dismissPending("upcoming", 20 * hour, snoozed = false, now = 14 * hour))
    val restored = AlarmTurns(JSONObject(history.encode().toString())).dismissals()
    check(restored.map { it.getString("source") to it.getString("how") } == listOf("upcoming" to "upcoming", "ringing" to "ring"))
    check(restored.first().getLong("dismissedAt") == 14 * hour)
    println("Desativados recentes OK")
    // A custom tone rings last; the volume keys snooze every standard alarm together and leave it.
    val queue = AlarmTurns()
    val toneSources = JSONObject().put("music", "v1").put("gym", "v1").put("pill", "v1")
    queue.replace(listOf(alarm("music", 0L).put("sound", "custom").put("snooze", 10), alarm("gym", 0L).put("snooze", 10),
        alarm("pill", 0L).put("sound", "silent").put("snooze", 10)), toneSources, JSONObject(), 0L, 0L)
    queue.collect(ALARM, 0L)
    val ringing = checkNotNull(queue.selectAlarm(0L))
    check(ringing.getString("source") != "music")
    val volume = queue.snoozeAll(ringing, 30_000L)
    check(volume.size == 2 && volume.all { it.snoozed?.getLong("at") == 30_000L + 10 * minute })
    check(checkNotNull(queue.selectAlarm(30_000L)).getString("source") == "music")
    check(queue.snoozeAll(checkNotNull(queue.selectAlarm(30_000L)), 31_000L).isEmpty())
    check(queue.waiting(ALARM).map { it.getString("source") } == listOf("music"))
    println("Volume e toque diferente OK")
    // The gesture on the screen snoozes the whole queue, also the custom tone; the list waits for the OK.
    queue.collect(ALARM, 11 * minute)
    val everyone = queue.snoozeAll(checkNotNull(queue.selectAlarm(11 * minute)), 11 * minute, everyTone = true)
    check(everyone.map { it.job?.getString("source") }.toSet() == setOf("music", "gym", "pill") && queue.waiting(ALARM).isEmpty())
    val returns = queue.snoozes(11 * minute).associate { it.getString("source") to it.getLong("at") }
    val outcomes = listOf(TurnOutcome("gym", "Academia", false, 0L), TurnOutcome("gym", "Academia", true, 1L),
        TurnOutcome("music", "", true, 1L), TurnOutcome("bath", "Banho", false, 1L), TurnOutcome("gone", "Pausado", true, 1L))
    val summary = queueSummary(outcomes, returns) { "${it / minute} min" }
    check(summary.headline == "2 despertadores em soneca · 1 desativado")
    check(summary.lines == listOf("Academia" to "Volta às 21 min", "Despertador" to "Volta às 21 min", "Banho" to "Desativado", "Pausado" to "Não volta a tocar"))
    println("Fila inteira em soneca OK")
    // Postponing moves one occurrence, counted from its own time. It survives a new plan and waits on its own.
    val later = AlarmTurns()
    val laterSources = JSONObject().put("pill", "v1").put("gym", "v1")
    val plan = listOf(alarm("pill", 7 * hour), alarm("gym", 8 * hour), alarm("pill-next", 31 * hour).put("source", "pill"))
    later.replace(plan, laterSources, JSONObject(), 0L, 0L)
    check(later.postpone("pill", 7 * hour + 1, 60, 0L) == null)
    check(later.postpone("pill", 7 * hour, 60, 0L) == 8 * hour && later.postpone("pill", 8 * hour, 120, 0L) == 10 * hour)
    val postponed = AlarmTurns(JSONObject(later.encode().toString()))
    postponed.replace(plan, laterSources, JSONObject(), minute, 0L)
    check(postponed.jobs.map { it.getString("source") to it.getLong("at") }.toSet() == setOf("pill" to 10 * hour, "gym" to 8 * hour, "pill" to 31 * hour))
    check(postponed.dispensed(minute).single().getLong("at") == 7 * hour)
    postponed.collect(ALARM, 8 * hour)
    check(postponed.finish(checkNotNull(postponed.selectAlarm(8 * hour)), 8 * hour, snooze = true) != null)
    check(postponed.extendSnoozes(30, 8 * hour) && postponed.jobs.single { it.has(POSTPONED) }.getLong("at") == 10 * hour)
    // Once it rings it is a common alarm: its snooze joins the others.
    postponed.collect(ALARM, 10 * hour)
    val rungLate = checkNotNull(postponed.waiting(ALARM).single { it.getString("source") == "pill" })
    check(postponed.finish(rungLate, 10 * hour, snooze = true)?.snoozed?.has(POSTPONED) == false)
    // Dismissed before it rings, or moved into its alarm's pause.
    val nextPill = postponed.jobs.single { it.getLong("at") == 31 * hour }
    check(postponed.postpone("pill", 31 * hour, 60, 11 * hour) == 32 * hour)
    check(postponed.dismissPending("${nextPill.getString("id")}:snooze:${11 * hour}", 32 * hour, snoozed = true, now = 12 * hour))
    check(postponed.dismissals().first().getString("how") == "upcoming")
    val intoPause = AlarmTurns()
    intoPause.replace(listOf(alarm("pill", 7 * hour)), laterSources, JSONObject().put("pill", JSONObject().put("startAt", 8 * hour)), 0L, 0L)
    check(intoPause.postpone("pill", 7 * hour, 60, 0L) == null && intoPause.jobs.single().getLong("at") == 7 * hour)
    println("Próximo despertador adiado OK")
    // Event notification buttons: create, show as existing, ring natively, and hand over to the app's plan.
    val day = 10 * hour
    val agenda = AlarmTurns()
    agenda.replace(listOf(alarm("meeting", day - 2 * hour).put("mode", "notification")), JSONObject().put("meeting", "v1"), JSONObject(), 0L, 0L)
    check(agenda.quickChoices(day, 0L).map { it.minutes to it.exists } == listOf(60 to false, 30 to false))
    check(agenda.quickChoices(day, day - 40 * minute).map { it.minutes } == listOf(30))
    val template = JSONObject().put("snooze", 10).put("sound", "default").put("toneUri", "content://x").put("title", "x")
    val created = checkNotNull(agenda.addQuick("meeting", day, 60, template, 0L))
    check(created.getLong("at") == day - hour && !created.has("toneUri") && !created.has("title"))
    check(agenda.addQuick("meeting", day, 60, template, 0L) == null)
    check(agenda.quickChoices(day, 0L).first().exists)
    // A new plan keeps it while the app has not saved it.
    agenda.replace(emptyList(), JSONObject(), JSONObject(), 0L, 0L)
    val quick = AlarmTurns(JSONObject(agenda.encode().toString()))
    check(quick.quickRequests().single().getLong("at") == day - hour)
    quick.collect(ALARM, day - hour)
    check(quick.finish(checkNotNull(quick.selectAlarm(day - hour)), day - hour, snooze = true, chosen = 30)?.snoozed?.getLong("at") == day - 30 * minute)
    check(quick.extendSnoozes(10, day - hour) && quick.snoozes(day - hour).single().getLong("at") == day - 20 * minute)
    // A snooze pushed into its alarm's pause ends, as when snoozing into it.
    val paused = AlarmTurns()
    paused.replace(listOf(alarm("pausado", day)), JSONObject().put("pausado", "v1"),
        JSONObject().put("pausado", JSONObject().put("startAt", day + 15 * minute).put("endBefore", day + hour)), 0L, 0L)
    paused.collect(ALARM, day)
    check(paused.finish(checkNotNull(paused.selectAlarm(day)), day, snooze = true)?.snoozed != null)
    check(paused.extendSnoozes(10, day) && paused.snoozes(day).isEmpty())
    check(agenda.acknowledgeQuick(setOf("meeting:$day:60:0")) && agenda.jobs.isEmpty() && agenda.quickRequests().isEmpty())
    println("Botões da notificação do evento e soneca escolhida OK")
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
