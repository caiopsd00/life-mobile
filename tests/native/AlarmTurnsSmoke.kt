package expo.modules.lifealarm

import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.ServerSocket
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.concurrent.thread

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
    // "Desfazer" of the change that brought it back dismisses it again, also for the next plans, and no other ring.
    val dismissedAgain = AlarmTurns(JSONObject(afterRestart.encode().toString()))
    check(dismissedAgain.dispenseAgain("first", 100L, 80L) && !dismissedAgain.dispenseAgain("first", 100L, 80L))
    dismissedAgain.replace(listOf(actionFirst, actionSecond, nextDay), sources, JSONObject(), 80L, 0L)
    check(dismissedAgain.jobs.map { it.getString("id") } == listOf("second", "tomorrow") && dismissedAgain.dispensed(80L).single().getLong("at") == 100L)
    check(dismissedAgain.move("second", 100L, 200L, 80L) && !dismissedAgain.dispenseAgain("second", 200L, 80L))
    afterRestart.collect(ALARM, 101L)
    check(!afterRestart.dismissPending("first", 100L, snoozed = false, now = 102L))
    val snooze = checkNotNull(afterRestart.finish(actionFirst, 102L, snooze = true)?.snoozed)
    val snoozeId = snooze.getString("id")
    val snoozeAt = snooze.getLong("at")
    check(!afterRestart.dismissPending(snoozeId, snoozeAt, snoozed = false, now = 103L))
    check(afterRestart.dismissPending(snoozeId, snoozeAt, snoozed = true, now = 103L))
    check(afterRestart.pendingAlarm("tomorrow", 86_400_100L, snoozed = false) != null)
    check(afterRestart.snoozes(103L).isEmpty())
    // Near snoozes return together: a ringing alarm brings those due within the app's default snooze, and a snooze
    // counts from the latest one. A longer snooze keeps its own time. Notifications bring nothing.
    val minute = 60_000L
    fun grouped(id: String, at: Long) = alarm(id, at).put("snooze", 10).put(GROUP_SNOOZE, 10)
    val group = AlarmTurns()
    group.replace(listOf(grouped("long", 0L), grouped("near", minute), grouped("third", 5 * minute),
        alarm("note", 4 * minute).put("mode", "notification")), JSONObject().put("long", "v1").put("near", "v1").put("third", "v1").put("note", "v1"),
        JSONObject(), 0L, 0L)
    group.collect(ALARM, 0L)
    val firstSnooze = checkNotNull(group.finish(checkNotNull(group.selectAlarm(0L)), 0L, snooze = true, chosen = 30))
    check(firstSnooze.snoozed?.getLong("at") == 30 * minute)
    // The closing screen names the action and the alarm.
    check(closingMessage("Academia", true, firstSnooze) { "às 07:20" } == ("Volta às 07:20" to "Academia"))
    check(closingMessage("", false, null) { "" } == ("Desativado" to "Despertador"))
    check(closingMessage("Academia", true, AlarmFinish(null)) { "" }.first == "Soneca não agendada")
    check(listOf(1, 60, 90, 120, 1440, 2160, 2885).map(::snoozeLength) == listOf("1 min", "1 h", "1 h 30 min", "2 h", "1 dia", "1 dia 12 h", "2 dias 5 min"))
    group.collect(ALARM, minute)
    check(group.waiting(ALARM).map { it.getString("source") } == listOf("near"))
    check(group.finish(checkNotNull(group.selectAlarm(minute)), minute, snooze = true)?.snoozed?.getLong("at") == 11 * minute)
    group.collect("notification", 4 * minute)
    check(group.snoozes(4 * minute).map { it.getLong("at") } == listOf(11 * minute, 30 * minute))
    group.collect(ALARM, 5 * minute)
    check(group.waiting(ALARM).map { it.getString("source") } == listOf("third", "near"))
    // The whole queue snoozes together; "+30 min" on its notice moves only the alarms it names, not one taken to that same time.
    check(group.snoozeAll(checkNotNull(group.selectAlarm(5 * minute)), 5 * minute, everyTone = true).all { it.snoozed?.getLong("at") == 15 * minute })
    val both = setOf("near", "third")
    fun AlarmTurns.named(at: Long) = queueSnoozes(at, 6 * minute).map { it.getString("source") }.toSet()
    check(AlarmTurns(JSONObject(group.encode().toString())).run { move("long", 30 * minute, 15 * minute, 6 * minute) && named(15 * minute) == both &&
        extendSnoozes(15 * minute, 30, 6 * minute) && named(45 * minute) == both && snoozes(6 * minute).first().getString("source") == "long" })
    // Turned off or moved alone, one leaves the notice; "Desfazer" puts it there again.
    check(AlarmTurns(JSONObject(group.encode().toString())).run { dismissWaiting("near", 15 * minute, 6 * minute) && named(15 * minute) == setOf("third") &&
        AlarmTurns(JSONObject(encode().toString())).run { undoDismissal("near", 15 * minute, 6 * minute) != null && named(15 * minute) == both } &&
        move("third", 15 * minute, 75 * minute, 6 * minute) && named(15 * minute).isEmpty() &&
        move("third", 75 * minute, 15 * minute, 6 * minute) && named(15 * minute) == setOf("third") })
    // Closed only because all of them left, the notice is back with "Desfazer", as it is after a restart, even with the app ended in
    // between; the one the user closed is not, until then.
    fun AlarmTurns.reopened() = AlarmTurns(JSONObject(encode().toString()))
    fun QueueNotice?.names() = this?.rings?.map { it.getString("source") }?.toSet()
    val noticed = group.reopened()
    check(noticed.followQueue(null, 6 * minute, dropped = true).names().isNullOrEmpty() && noticed.followQueue(15 * minute, 6 * minute).names() == both)
    check(noticed.followQueue(null, 6 * minute) == null && noticed.reopened().followQueue(null, 6 * minute, dropped = true).run { names() == both && this?.at == 15 * minute })
    for (id in both) check(noticed.dismissWaiting(id, 15 * minute, 6 * minute))
    check(noticed.followQueue(15 * minute, 6 * minute)?.run { rings.isEmpty() && changed } == true && noticed.followQueue(null, 6 * minute)?.changed == false)
    val again15 = noticed.reopened().apply { check(undoDismissal("near", 15 * minute, 6 * minute) != null) }.followQueue(null, 6 * minute)
    check(again15.names() == setOf("near") && again15?.back == true)
    // On the notification of one alarm, it moves alone, even with another returning at the same time.
    check(AlarmTurns(JSONObject(group.encode().toString())).run { move("near", 15 * minute, 75 * minute, 6 * minute) &&
        snoozes(6 * minute).map { it.getString("source") to it.getLong("at") }.toSet() ==
            setOf("long" to 30 * minute, "near" to 75 * minute, "third" to 15 * minute) })
    // "Desfazer" takes it back to the time it had, unless that time passed.
    check(AlarmTurns(JSONObject(group.encode().toString())).run { move("near", 15 * minute, 75 * minute, 6 * minute) &&
        !move("near", 75 * minute, 15 * minute, 16 * minute) && move("near", 75 * minute, 15 * minute, 7 * minute) })
    check(group.extendSnoozes(15 * minute, 30, 6 * minute))
    check(group.snoozes(6 * minute).map { it.getString("source") to it.getLong("at") }.toSet() ==
        setOf("long" to 30 * minute, "near" to 45 * minute, "third" to 45 * minute))
    // From the list the queue left: each one's own snooze, or a longer one, always added to the time it already returns.
    check(group.resnooze(setOf("long"), null, 7 * minute) && group.resnooze(both, 60, 7 * minute))
    check(group.snoozes(7 * minute).map { it.getString("source") to it.getLong("at") }.toSet() ==
        setOf("long" to 40 * minute, "near" to 105 * minute, "third" to 105 * minute))
    check(group.resnooze(setOf("near"), null, 8 * minute) && group.resnooze(setOf("near"), null, 9 * minute))
    // One already due counts from now.
    check(group.resnooze(setOf("long"), null, 41 * minute))
    check(group.snoozes(41 * minute).map { it.getString("source") to it.getLong("at") }.toSet() ==
        setOf("long" to 51 * minute, "near" to 125 * minute, "third" to 105 * minute))
    // A length chosen for the ringing alarm is only for it: the snooze that was near stays.
    val alone = AlarmTurns()
    alone.replace(listOf(grouped("first", 0L), grouped("second", 2 * minute)), JSONObject().put("first", "v1").put("second", "v1"), JSONObject(), 0L, 0L)
    alone.collect(ALARM, 0L)
    check(alone.finish(checkNotNull(alone.selectAlarm(0L)), 0L, snooze = true) != null)
    alone.collect(ALARM, 2 * minute)
    for (source in listOf("first", "second")) {
        val ringing = checkNotNull(alone.waiting(ALARM).single { it.getString("source") == source })
        check(alone.finish(ringing, 2 * minute, snooze = true, chosen = if (source == "second") 60 else null) != null)
    }
    check(alone.snoozes(2 * minute).associate { it.getString("source") to it.getLong("at") } == mapOf("first" to 12 * minute, "second" to 62 * minute))
    println("Sonecas sincronizadas OK")

    // Dismissals are listed newest first; each new one clears those older than 12 hours.
    val hour = 60 * minute
    val history = AlarmTurns()
    history.replace(listOf(alarm("old", 0L), alarm("ringing", 13 * hour), alarm("upcoming", 20 * hour)), JSONObject()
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
    // After an action on one alarm the rest of the queue only vibrates, except the ones that need an action on the screen.
    check(onlyVibrates(ringing, true) && !onlyVibrates(ringing, false))
    check(!onlyVibrates(queue.waiting(ALARM).single(), true) && !onlyVibrates(alarm("panel", 0L).put(DOMO, DOMO_APPROVE), true))
    println("Volume e toque diferente OK")
    // The gesture on the screen snoozes the whole queue, also the custom tone; the list waits for the OK.
    queue.collect(ALARM, 11 * minute)
    val everyone = queue.snoozeAll(checkNotNull(queue.selectAlarm(11 * minute)), 11 * minute, everyTone = true)
    check(everyone.map { it.job?.getString("source") }.toSet() == setOf("music", "gym", "pill") && queue.waiting(ALARM).isEmpty())
    val returns = queue.snoozes(11 * minute).associate { it.getString("source") to it.getLong("at") }
    val outcomes = listOf(TurnOutcome("gym", "Academia", false, 0L), TurnOutcome("gym", "Academia", true, 1L), TurnOutcome("pill", "Remédio", true, 1L),
        TurnOutcome("music", "", true, 1L), TurnOutcome("bath", "Banho", false, 1L), TurnOutcome("gone", "Pausado", true, 1L))
    // The groups are the times they return, on the minute the list shows, whatever each alarm's group in the app.
    val rows = summaryRows(outcomes, returns + ("gym" to 21 * minute + 40_000L) + ("pill" to 120 * minute))
    check(rows.map { it.title to it.returnsAt } == listOf("Despertador" to 21 * minute, "Academia" to 21 * minute + 40_000L,
        "Remédio" to 120 * minute, "Pausado" to null, "Banho" to null))
    check(summaryGroups(rows).map { (at, members) -> at to members.map { it.title } } ==
        listOf(21 * minute to listOf("Despertador", "Academia"), 120 * minute to listOf("Remédio"), null to listOf("Pausado")))
    // One of the next rings turned off on the list is a row of its own: the same alarm, in snooze, stays where it was.
    val undoneThere = summaryRows(outcomes + TurnOutcome("pill", "Remédio · amanhã às 07:00", false, 2L, undo = 31 * hour, key = "pill@${31 * hour}"), returns + ("pill" to 120 * minute))
    check(undoneThere.filter { it.source == "pill" }.map { it.snoozed to it.outcome.undo } == listOf(true to null, false to 31 * hour))
    println("Fila inteira em soneca OK")
    // The next rings, below that list: in order, several of one alarm included, without the ones already in it, the panel's and what "Não perturbe" will keep.
    val soon = AlarmTurns()
    val nextOnes = listOf(alarm("pill", 7 * hour), alarm("gym", 8 * hour).put("snooze", 5), alarm("bus", 9 * hour), alarm("nap", 10 * hour), alarm("bath", 11 * hour),
        alarm("tea", 12 * hour), alarm("pill-next", 31 * hour).put("source", "pill"))
    val nextSources = JSONObject(nextOnes.associate { it.getString("source") to "v1" })
    soon.replace(nextOnes, nextSources, JSONObject(), 0L, 0L)
    check(soon.move("tea", 12 * hour, 7 * hour + minute, 0L))
    soon.ringDomo(DOMO_APPROVE, 6 * hour)
    fun AlarmTurns.next(shown: Set<Pair<String, Long>> = emptySet(), count: Int = 5) = upcoming(shown, hour, count).map { it.getString("source") to it.getLong("at") }
    check(soon.next() == listOf("pill" to 7 * hour, "tea" to 7 * hour + minute, "gym" to 8 * hour, "bus" to 9 * hour, "nap" to 10 * hour))
    check(soon.next(setOf("tea" to 7 * hour + minute), count = 9).map { it.first } == listOf("pill", "gym", "bus", "nap", "bath", "pill"))
    check(soon.reopened().run { setQuiet(Quiet(standalone = true, agendas = true, except = emptySet(), domo = emptySet(), until = 9 * hour), hour); next().first() == "bus" to 9 * hour })
    // Later, each counts from its own time, and only the ones asked for move; with different snoozes, by the app's default.
    check(soon.reopened().run { postpone(listOf("gym" to 8 * hour), null, hour) && next()[2] == "gym" to 8 * hour + 5 * minute && next(count = 9).size == 7 })
    check(soon.reopened().run { postpone(listOf("pill" to 7 * hour, "bus" to 9 * hour), 30, hour) && next(count = 9).run { "pill" to 7 * hour + 30 * minute in this && "bus" to 9 * hour + 30 * minute in this && "pill" to 31 * hour in this } })
    check(soon.reopened().run { !postpone(listOf("gone" to hour), null, hour) && next() == soon.next() })
    // Off, only that ring goes, moved or not: the same plan does not bring it back, and "Desfazer" does, once.
    for ((source, at) in listOf("pill" to 7 * hour, "tea" to 7 * hour + minute)) soon.reopened().run {
        val job = jobs.first { it.getString("source") == source && it.getLong("at") == at }
        check(dismissPending(job.getString("id"), at, job.optBoolean("snoozed"), hour, undoable = true))
        replace(nextOnes, nextSources, JSONObject(), hour, 0L)
        check(source to at !in next(count = 9) && next(count = 9).size == 6)
        check(undoDismissal(source, at, hour + minute) != null && undoDismissal(source, at, hour + minute) == null && next(count = 9).size == 7)
        replace(nextOnes, nextSources, JSONObject(), hour + minute, 0L)
        check(next() == soon.next())
    }
    println("Próximos depois da fila OK")
    // Moving takes one occurrence to another time. It survives a new plan and waits on its own.
    val later = AlarmTurns()
    val laterSources = JSONObject().put("pill", "v1").put("gym", "v1")
    val plan = listOf(alarm("pill", 7 * hour), alarm("gym", 8 * hour), alarm("pill-next", 31 * hour).put("source", "pill"))
    later.replace(plan, laterSources, JSONObject(), 0L, 0L)
    check(!later.move("pill", 7 * hour + 1, 8 * hour, 0L) && !later.move("pill", 7 * hour, 0L, 0L))
    check(later.move("pill", 7 * hour, 8 * hour, 0L) && later.move("pill", 8 * hour, 10 * hour, 0L))
    // Also before its own time, which then does not ring again; taken to that time, it is no longer moved.
    val sooner = AlarmTurns(JSONObject(later.encode().toString()))
    check(sooner.move("pill", 10 * hour, 6 * hour, 0L))
    sooner.collect(ALARM, 6 * hour)
    check(sooner.finish(checkNotNull(sooner.selectAlarm(6 * hour)), 6 * hour, snooze = false) != null)
    sooner.replace(plan, laterSources, JSONObject(), 6 * hour + minute, 0L)
    check(sooner.jobs.filter { it.getString("source") == "pill" }.map { it.getLong("at") } == listOf(31 * hour))
    val home = AlarmTurns(JSONObject(later.encode().toString()))
    check(home.move("pill", 10 * hour, 7 * hour, 0L) && home.snoozes(0L).isEmpty() && home.dispensed(0L).isEmpty())
    val postponed = AlarmTurns(JSONObject(later.encode().toString()))
    postponed.replace(plan, laterSources, JSONObject(), minute, 0L)
    check(postponed.jobs.map { it.getString("source") to it.getLong("at") }.toSet() == setOf("pill" to 10 * hour, "gym" to 8 * hour, "pill" to 31 * hour))
    check(postponed.dispensed(minute).single().getLong("at") == 7 * hour)
    postponed.collect(ALARM, 8 * hour)
    check(postponed.finish(checkNotNull(postponed.selectAlarm(8 * hour)), 8 * hour, snooze = true) != null)
    check(postponed.move("gym", 8 * hour + 10 * minute, 8 * hour + 40 * minute, 8 * hour) && postponed.jobs.single { it.has(POSTPONED) }.getLong("at") == 10 * hour)
    check(!postponed.resnooze(setOf("pill"), 5, 8 * hour))
    // Once it rings it is a common alarm: its snooze joins the others.
    postponed.collect(ALARM, 10 * hour)
    val rungLate = checkNotNull(postponed.waiting(ALARM).single { it.getString("source") == "pill" })
    check(postponed.finish(rungLate, 10 * hour, snooze = true)?.snoozed?.has(POSTPONED) == false)
    // Editing the alarm cancels its postponed ring and brings the original time back.
    val edited = AlarmTurns()
    edited.replace(plan, laterSources, JSONObject(), 0L, 0L)
    check(edited.move("pill", 7 * hour, 8 * hour, 0L))
    edited.replace(plan, JSONObject().put("pill", "v2").put("gym", "v1"), JSONObject(), minute, 0L)
    check(edited.jobs.filter { it.getString("source") == "pill" }.map { it.getLong("at") } == listOf(7 * hour, 31 * hour))
    // Going back to its own time needs no new plan from the app; once that time passed, nothing comes back.
    val undone = AlarmTurns()
    undone.replace(plan, laterSources, JSONObject(), 0L, 0L)
    check(undone.move("pill", 7 * hour, 8 * hour, 0L) && undone.cancelSnooze("pill", minute))
    check(undone.jobs.filter { it.getString("source") == "pill" }.map { it.getLong("at") }.sorted() == listOf(7 * hour, 31 * hour))
    check(undone.dispensed(minute).isEmpty() && undone.snoozes(minute).isEmpty())
    check(undone.move("pill", 7 * hour, 8 * hour, 0L) && undone.cancelSnooze("pill", 7 * hour + minute))
    check(undone.jobs.none { it.getString("source") == "pill" && it.getLong("at") < 31 * hour })
    // Dismissed before it rings, or moved into its alarm's pause.
    val nextPill = postponed.jobs.single { it.getLong("at") == 31 * hour }
    check(postponed.move("pill", 31 * hour, 32 * hour, 11 * hour))
    check(postponed.dismissPending("${nextPill.getString("id")}:snooze:${11 * hour}", 32 * hour, snoozed = true, now = 12 * hour))
    check(postponed.dismissals().first().getString("how") == "upcoming")
    val intoPause = AlarmTurns()
    intoPause.replace(listOf(alarm("pill", 7 * hour)), laterSources, JSONObject().put("pill", JSONObject().put("startAt", 8 * hour)), 0L, 0L)
    check(!intoPause.move("pill", 7 * hour, 8 * hour, 0L) && intoPause.jobs.single().getLong("at") == 7 * hour)
    // Another day of the alarm was dismissed: its signature is another, but the app says which rings it still has.
    val week = listOf(alarm("pill", 7 * hour), alarm("pill-2", 31 * hour).put("source", "pill"), alarm("pill-3", 55 * hour).put("source", "pill"))
    val otherDay = AlarmTurns()
    otherDay.replace(week, laterSources, JSONObject(), 0L, 0L)
    otherDay.collect(ALARM, 7 * hour)
    check(otherDay.finish(checkNotNull(otherDay.selectAlarm(7 * hour)), 7 * hour, snooze = true) != null && otherDay.move("pill", 31 * hour, 33 * hour, 7 * hour))
    check(otherDay.held(7 * hour).map(::heldKey) == listOf("pill@${7 * hour}", "pill@${31 * hour}"))
    fun verdicts(vararg said: Pair<Long, Boolean>) = JSONObject().apply { for ((at, stays) in said) put("pill@$at", stays) }
    fun changed(said: JSONObject, signature: String = "v2") = AlarmTurns(JSONObject(otherDay.encode().toString()))
        .apply { replace(week.take(2), JSONObject().put("pill", signature).put("gym", "v1"), JSONObject(), 7 * hour + minute, 0L, said) }
    val kept = changed(verdicts(7 * hour to true, 31 * hour to true))
    check(kept.snoozes(7 * hour).map { it.getLong("at") } == listOf(7 * hour + 10 * minute, 33 * hour) && kept.dispensed(8 * hour).size == 1)
    // From then on it is of the alarm as it is now: the next change, or its next snooze, finds nothing old in it.
    kept.collect(ALARM, 7 * hour + 10 * minute)
    val rang = checkNotNull(kept.selectAlarm(7 * hour + 10 * minute))
    kept.replace(week.take(2), JSONObject().put("pill", "v3").put("gym", "v1"), JSONObject(), 7 * hour + 11 * minute, 0L, verdicts(7 * hour to true, 31 * hour to true))
    check(kept.finish(rang, 7 * hour + 12 * minute, snooze = true)?.snoozed != null)
    // Its commitment was finished: the snooze ends, also while it rings, and "Desfazer" brings it back; a moved ring still ahead returns
    // to its own time with the commitment. Any other change lets the one that rings go on.
    val finishing = AlarmTurns(JSONObject(otherDay.encode().toString()))
    finishing.collect(ALARM, 7 * hour + 10 * minute)
    check(finishing.selectAlarm(7 * hour + 10 * minute) != null)
    fun ended(said: Any) = AlarmTurns(JSONObject(finishing.encode().toString())).apply {
        replace(emptyList(), JSONObject().put("pill", "v2").put("gym", "v1"), JSONObject(), 7 * hour + 11 * minute, 0L,
            JSONObject().put("pill@${7 * hour}", said).put("pill@${31 * hour}", said))
    }
    check(ended(false).waiting(ALARM).size == 1)
    val finished = ended("finished")
    check(finished.jobs.isEmpty() && finished.dispensed(8 * hour).isEmpty() && finished.dismissals().map { it.getLong(OWN_TIME) } == listOf(7 * hour))
    check(finished.undoDismissal("pill", 7 * hour + 10 * minute, 7 * hour + 12 * minute) != null && finished.waiting(ALARM).single().has(RING_UNTIL))
    // The day of the moved ring was dismissed: only it goes. The signature alone, as when the time changed, takes both.
    check(changed(verdicts(7 * hour to true, 31 * hour to false)).snoozes(7 * hour).map { it.getLong("at") } == listOf(7 * hour + 10 * minute))
    check(changed(JSONObject()).snoozes(7 * hour).isEmpty() && changed(JSONObject(), "v1").snoozes(7 * hour).size == 2)
    // Two of its days are now apart from the series: the snooze, the moved ring and the dismissed one go on, each under its new alarm.
    fun apart(day: Int) = alarm("day$day:0", (7 + 24L * day) * hour).put("source", "day$day").put("sound", "silent")
    fun apartNow(turns: AlarmTurns, now: Long, vararg days: Int) = turns.replace(days.map(::apart).filter { it.getLong("at") > now },
        JSONObject().put("pill", "v2").apply { for (day in days) put("day$day", "d1") }, JSONObject(), now, 0L,
        JSONObject().apply { for (day in days) put("pill@${(7 + 24L * day) * hour}", apart(day)) })
    val separated = AlarmTurns(JSONObject(otherDay.encode().toString()))
    apartNow(separated, 7 * hour + minute, 0, 1)
    check(separated.snoozes(7 * hour).map { Triple(it.getString("source"), it.getLong("at"), it.optString("sound")) } ==
        listOf(Triple("day0", 7 * hour + 10 * minute, "silent"), Triple("day1", 33 * hour, "silent")))
    check(separated.jobs.size == 2 && separated.cancelSnooze("day1", 8 * hour) && separated.jobs.single { it.getString("source") == "day1" }.getLong("at") == 31 * hour)
    fun fresh() = listOf(alarm("pill", 7 * hour), alarm("pill-2", 31 * hour).put("source", "pill"))
    val off = AlarmTurns()
    off.replace(fresh(), laterSources, JSONObject(), 0L, 0L)
    check(off.dismissPending("pill", 7 * hour, snoozed = false, now = 6 * hour))
    apartNow(off, 6 * hour + minute, 0)
    check(off.jobs.none { it.getString("source") == "day0" } && off.restoreDispensed("day0", 6 * hour + minute))
    // Dismissed in the app before its day was apart, it is listed under the alarm it is of now, and "Desfazer" still finds it.
    val listed = AlarmTurns()
    listed.replace(fresh(), laterSources, JSONObject(), 0L, 0L)
    check(listed.dismissWaiting("pill", 7 * hour, 6 * hour))
    apartNow(listed, 6 * hour + minute, 0)
    check(listed.dismissals().single().getString("source") == "day0" && listed.undoDismissal("pill", 7 * hour, 6 * hour + 2 * minute) != null)
    // The one that rings keeps the name its screen knows, also through its snooze, until the next plan.
    val ringingApart = AlarmTurns()
    ringingApart.replace(fresh(), laterSources, JSONObject(), 0L, 0L)
    ringingApart.collect(ALARM, 7 * hour)
    val onScreen = checkNotNull(ringingApart.selectAlarm(7 * hour))
    apartNow(ringingApart, 7 * hour + minute, 0)
    check(ringingApart.finish(onScreen, 7 * hour + 2 * minute, snooze = true)?.snoozed?.getString("source") == "pill")
    apartNow(ringingApart, 7 * hour + 3 * minute, 0)
    check(ringingApart.snoozes(7 * hour).single().let { it.getString("source") == "day0" && it.getLong("at") == 7 * hour + 12 * minute })
    // Another sound or length keeps the signature: a ring that waits follows its alarm at once, and one that rings goes on as it began.
    val tuned = AlarmTurns()
    fun pills(sound: String, minutes: Int) = listOf(7 * hour, 31 * hour, 55 * hour).map { alarm("pill:$it", it).put("source", "pill").put("sound", sound).put("ringMinutes", minutes) }
    tuned.replace(pills("silent", 5).onEach { it.put("noticeLead", 60) }, laterSources, JSONObject(), 0L, 0L)
    tuned.collect(ALARM, 7 * hour)
    check(tuned.selectAlarm(7 * hour) != null && tuned.move("pill", 31 * hour, 33 * hour, 7 * hour))
    val waited = tuned.snoozes(7 * hour).single().getString("id")
    tuned.replace(pills("default", 20), laterSources, JSONObject(), 7 * hour + minute, 0L)
    check(tuned.snoozes(7 * hour).single().run { getString("sound") == "default" && getInt("ringMinutes") == 20 && !has("noticeLead") &&
        getString("id") == waited && getLong("at") == 33 * hour && getLong(POSTPONED) == 31 * hour })
    check(tuned.waiting(ALARM).single().run { getString("sound") == "silent" && getInt("ringMinutes") == 5 })
    println("Próximo despertador deslocado OK")
    // "Reativar hoje": one that is off rings once more, snoozes as any other and, once turned off, leaves nothing behind.
    val again = AlarmTurns()
    again.replace(listOf(alarm("gym", 8 * hour)), JSONObject().put("gym", "v1"), JSONObject(), 0L, 0L)
    val passed = alarm("pill", 7 * hour)
    check(!again.ringAgain(passed, 9 * hour, 9 * hour) && again.ringAgain(passed, 10 * hour, 9 * hour) && !again.ringAgain(passed, 11 * hour, 9 * hour))
    val offSources = JSONObject().put("gym", "v1").put("pill", "off")
    again.replace(emptyList(), offSources, JSONObject(), 9 * hour, 0L)
    check(again.snoozes(9 * hour).single().run { getLong("at") == 10 * hour && getLong(POSTPONED) == 7 * hour } && again.reactivated() == listOf("pill"))
    again.collect(ALARM, 10 * hour)
    check(!again.ringAgain(passed, 11 * hour, 10 * hour))
    check(again.finish(checkNotNull(again.selectAlarm(10 * hour)), 10 * hour, snooze = true)?.snoozed != null && again.reactivated() == listOf("pill"))
    again.replace(emptyList(), offSources, JSONObject(), 10 * hour + minute, 0L)
    check(again.cancelSnooze("pill", 10 * hour + 2 * minute) && again.reactivated().isEmpty() && again.jobs.none { it.getString("source") == "pill" })
    // Edited or deleted, the alarm loses it.
    check(again.ringAgain(passed, 12 * hour, 11 * hour))
    again.replace(emptyList(), JSONObject().put("gym", "v1"), JSONObject(), 11 * hour, 0L)
    check(again.snoozes(11 * hour).isEmpty())
    // Its snooze was lost with the phone off: it holds nothing back, with a new plan in between or not.
    val flat = AlarmTurns()
    flat.replace(listOf(alarm("pill", 7 * hour)), JSONObject().put("pill", "v1"), JSONObject(), 0L, 0L)
    flat.collect(ALARM, 7 * hour)
    check(flat.finish(checkNotNull(flat.selectAlarm(7 * hour)), 7 * hour, snooze = true)?.snoozed != null)
    val planned = AlarmTurns(JSONObject(flat.encode().toString())).apply { replace(emptyList(), JSONObject().put("pill", "v1"), JSONObject(), 8 * hour, 0L) }
    check(planned.jobs.isEmpty() && !flat.ringAgain(passed, 9 * hour, 7 * hour + 40 * minute))
    for (back in listOf(flat, planned)) check(back.ringAgain(passed, 9 * hour, 8 * hour) && back.jobs.single().getLong("at") == 9 * hour)
    println("Reativar hoje OK")
    // The phone was off from before 7:00 to 7:35: the alarm of 7:00 and its notice are lost, but a reminder matters until its event starts.
    fun reminder(id: String, at: Long) = alarm(id, at).put("mode", REMINDER)
    val visit = AlarmPresentation.strip(reminder("visit", 7 * hour).put("title", "Visita").put("reminder", JSONObject().put("start", 8 * hour)))
    check(visit.getLong(EVENT_AT) == 8 * hour && !visit.has("title") && !visit.has("reminder"))
    val lateSources = JSONObject().put("pill", "v1").put("gym", "v1").put("visit", "v1").put("begun", "v1").put("old", "v1")
    val late = AlarmTurns()
    late.replace(listOf(alarm("pill", 7 * hour), alarm("gym", 8 * hour), visit, reminder("begun", 7 * hour).put(EVENT_AT, 7 * hour + minute),
        // From a plan of before, without the start of the event, and the notice of an alarm.
        reminder("old", 7 * hour), reminder("gym:notice", 7 * hour).put("source", "gym").put("alarmAt", 8 * hour)), lateSources, JSONObject(), 0L, 0L)
    val back = 7 * hour + 35 * minute
    check(late.nextDue(ALARM, 0L) == 7 * hour && late.nextDue(ALARM, 7 * hour + 30 * minute) == 7 * hour && late.nextDue(ALARM, back) == 8 * hour)
    // Before the first unlock there is no title: it waits for it, and nothing wakes the phone in vain.
    check(late.nextDue(REMINDER, back, unlocked = false) == null && late.collect(REMINDER, back, unlocked = false) && late.waiting(REMINDER).isEmpty())
    late.replace(emptyList(), lateSources, JSONObject(), back, 0L)
    check(AlarmTurns(JSONObject(late.encode().toString())).run { collect(REMINDER, 8 * hour) && jobs.isEmpty() })
    check(late.nextDue(REMINDER, back) == 7 * hour && late.collect(REMINDER, back) && late.waiting(REMINDER).single().getString("id") == "visit")
    check(late.nextDue(REMINDER, back) == null && late.retryAt(REMINDER, back, ringing = true) == back + 15_000L)
    // An event of whole days matters until it ends, though it began at midnight.
    val holiday = AlarmPresentation.strip(reminder("holiday", 9 * hour).put("reminder", JSONObject().put("start", 0L).put("end", 24 * hour).put("allDay", JSONObject())))
    val whole = AlarmTurns()
    whole.replace(listOf(holiday), JSONObject().put("holiday", "v1"), JSONObject(), 0L, 0L)
    check(whole.nextDue(REMINDER, 9 * hour + 35 * minute) == 9 * hour && whole.nextDue(REMINDER, 24 * hour) == null)
    check(whole.collect(REMINDER, 9 * hour + 35 * minute) && whole.waiting(REMINDER).size == 1)
    // Due before the first unlock, a reminder goes out on time without its texts, only once. After it, it is completed in the same
    // notification, only once too, however late and even if the event began.
    val pin = AlarmTurns()
    pin.replace(listOf(JSONObject(visit.toString()).apply { remove(AWAITING) }), lateSources, JSONObject(), 0L, 0L)
    check(pin.nextDue(REMINDER, 7 * hour, unlocked = false) == 7 * hour && pin.collect(REMINDER, 7 * hour, unlocked = false))
    val nameless = pin.waiting(REMINDER)
    check(!nameless.single().optBoolean(UNTITLED) && pin.finishReminders(nameless, 7 * hour))
    check(pin.nextDue(REMINDER, 7 * hour, unlocked = false) == null && pin.retryAt(REMINDER, 7 * hour, ringing = false) == null)
    check(!pin.collect(REMINDER, 7 * hour + minute, unlocked = false) && pin.waiting(REMINDER).isEmpty())
    val named = AlarmTurns(JSONObject(pin.encode().toString()))
    named.replace(emptyList(), lateSources, JSONObject(), 9 * hour, 0L)
    check(named.nextDue(REMINDER, 9 * hour) == 7 * hour && named.collect(REMINDER, 9 * hour))
    val complete = named.waiting(REMINDER).map { JSONObject(it.toString()).put("reminder", JSONObject().put("start", 8 * hour)) }
    check(complete.single().optBoolean(UNTITLED) && eventTag(complete.single()) == eventTag(nameless.single()))
    check(named.finishReminders(complete, 9 * hour) && named.jobs.isEmpty())
    // Without texts even after it, as when they could not be kept, it does not go on forever.
    check(pin.collect(REMINDER, 7 * hour + minute) && pin.finishReminders(pin.waiting(REMINDER), 7 * hour + minute) && pin.jobs.isEmpty())
    // It restarted in the middle of a ring: with nothing ringing it goes on in seconds, not at the end of the turn. On again long
    // after, that queue is lost as any late alarm, except the panel's. While it rings, a change of the clock takes nothing.
    val cut = AlarmTurns()
    cut.replace(listOf(alarm("pill", 7 * hour), alarm("gym", 7 * hour)), lateSources, JSONObject(), 0L, 0L)
    cut.ringDomo(DOMO_APPROVE, 7 * hour)
    cut.collect(ALARM, 7 * hour)
    check(cut.presented(checkNotNull(cut.selectAlarm(7 * hour))) && cut.nextDue(ALARM, 7 * hour) == null)
    val restart = 7 * hour + minute
    check(cut.retryAt(ALARM, restart, ringing = true) == 7 * hour + 5 * minute && cut.retryAt(ALARM, restart, ringing = false) == restart + 15_000L)
    check(!cut.collect(ALARM, back, ringing = false) && !cut.collect(ALARM, 13 * hour, ringing = true) && cut.waiting(ALARM).size == 3)
    check(cut.collect(ALARM, back + 1, ringing = false) && cut.waiting(ALARM).single().let(::domoAlarm))
    println("Celular desligado, reiniciado e próximo horário a armar OK")
    // Off from 6:30 to 11:00, with alarms armed since 6:00: all of them ring, one after the other, also the snooze and the moved one, and
    // before the first unlock. Not what was dismissed. Each says when it was due until it is handled.
    val morningAlarms = listOf(alarm("nap", 6 * hour + minute), alarm("pill", 7 * hour), alarm("gym", 7 * hour + 40 * minute), alarm("skip", 8 * hour),
        alarm("bus", 8 * hour + 5 * minute), alarm("noon", 12 * hour))
    val morningSources = JSONObject().apply { for (job in morningAlarms) put(job.getString("source"), "v1") }
    fun armedAtSix(accepted: Boolean = true) = AlarmTurns().apply {
        followClock(1L, 1, 2 * hour, 6 * hour)
        armed(accepted, 6 * hour)
        replace(morningAlarms, morningSources, JSONObject(), 6 * hour, 0L)
        collect(ALARM, 6 * hour + minute)
        check(finish(checkNotNull(selectAlarm(6 * hour + minute)), 6 * hour + minute, snooze = true, chosen = 45) != null)
        check(dismissPending("skip", 8 * hour, snoozed = false, now = 6 * hour + 2 * minute) && move("bus", 8 * hour + 5 * minute, 9 * hour, 6 * hour + 2 * minute))
    }
    val eleven = 11 * hour
    /** The queue after the phone is on again at 11:00, in its second start unless told. */
    fun AlarmTurns.onAgain(start: Int = 2, sinceStart: Long = minute, installation: Long = 1L) = AlarmTurns(JSONObject(encode().toString())).apply {
        followClock(installation, start, sinceStart, eleven)
        armed(true, eleven)
    }
    fun AlarmTurns.rings(now: Long = eleven): List<String> { collect(ALARM, now, ringing = false); return waiting(ALARM).map { it.getString("source") } }
    val missed = armedAtSix().onAgain()
    check(missed.nextDue(ALARM, eleven, unlocked = false) == 6 * hour + 46 * minute)
    // A plan that arrives before they ring keeps them, but not the one deleted or finished meanwhile.
    val everySource = JSONObject(morningSources.toString())
    fun replanned(sources: JSONObject, verdicts: JSONObject = JSONObject()) = AlarmTurns(JSONObject(missed.encode().toString()))
        .apply { replace(morningAlarms.takeLast(1), sources, JSONObject(), eleven, 0L, verdicts) }.rings()
    check(replanned(everySource) == listOf("nap", "pill", "gym", "bus") && replanned(everySource, JSONObject().put("gym@${7 * hour + 40 * minute}", false)) == listOf("nap", "pill", "bus"))
    check(missed.rings() == listOf("nap", "pill", "gym", "bus") && missed.nextDue(ALARM, eleven) == 12 * hour)
    val late1 = checkNotNull(missed.selectAlarm(eleven))
    check(RingingAlarm(late1).missedAt == 6 * hour + 46 * minute && missed.finish(late1, eleven + minute, snooze = true)?.snoozed?.has(MISSED) == false)
    val late2 = checkNotNull(missed.selectAlarm(eleven + minute))
    check(missed.presented(late2) && missed.finish(late2, eleven + 2 * minute, snooze = false) != null && missed.dismissals().first().getLong("at") == eleven + minute)
    // Off again in the middle of that queue: the one that rang and the ones behind it start over.
    check(missed.presented(checkNotNull(missed.selectAlarm(eleven + 2 * minute))))
    val twice = AlarmTurns(JSONObject(missed.encode().toString())).apply { followClock(1L, 3, minute, 15 * hour) }
    check(twice.rings(15 * hour) == listOf("gym", "bus", "nap", "noon") && twice.waiting(ALARM).all { it.has(MISSED) && !it.has(RING_UNTIL) })
    // Nothing old rings when Android was not armed, after installing over a Life that did not know it, on another phone, or with the
    // clock moved by hand; with the clock behind after the battery died, and corrected later, it does.
    check(armedAtSix(accepted = false).onAgain().rings().isEmpty() && armedAtSix().onAgain(installation = 2L).rings().isEmpty())
    check(AlarmTurns(armedAtSix().encode().apply { remove("armedSince"); remove("clock") }).onAgain().rings().isEmpty())
    check(armedAtSix().onAgain(start = 1, sinceStart = 2 * hour + 10 * minute).rings().isEmpty())
    check(armedAtSix().onAgain(start = 1, sinceStart = 7 * hour).rings().size == 4)
    // A clock moved is told, to be saved before the next restart. A start Android did not count yet is still another start.
    check(armedAtSix().run { !followClock(1L, 1, 2 * hour + 10 * minute, 6 * hour + 10 * minute) && followClock(1L, 1, 2 * hour + 11 * minute, eleven) })
    check(armedAtSix().onAgain(start = 1).rings().size == 4)
    // With nobody there, it goes on saying when it was due after its own snooze, until the user handles it.
    val nobody = armedAtSix().onAgain()
    nobody.rings()
    val unseen = checkNotNull(nobody.finish(checkNotNull(nobody.selectAlarm(eleven)), eleven + 5 * minute, snooze = true, byUser = false)?.snoozed)
    nobody.collect(ALARM, unseen.getLong("at") + 2 * minute)
    val seen = nobody.waiting(ALARM).single { it.getString("source") == "nap" }
    check(RingingAlarm(seen).missedAt == 6 * hour + 46 * minute && nobody.finish(seen, 12 * hour, snooze = true)?.snoozed?.has(MISSED) == false)
    check(armedAtSix().apply { followClock(1L, 2, minute, hour); followClock(1L, 2, 2 * minute, eleven) }.rings().size == 4)
    println("Todos os despertadores perdidos tocam OK")
    // Postponed alarms leave the upcoming ones and wait in order.
    val bundles = AlarmTurns()
    val bundleSources = JSONObject().put("late", "v1").put("soon", "v1").put("far", "v1").put("meeting", "v1").put("holiday", "v1")
    bundles.replace(listOf(alarm("late", 2 * hour), alarm("soon", hour), alarm("far", 2 * hour + 1)), bundleSources, JSONObject(), 0L, 0L)
    check(bundles.move("late", 2 * hour, 3 * hour, 0L) && bundles.move("soon", hour, 150 * minute, 0L))
    check(bundles.snoozes(0L).map { it.getString("source") } == listOf("soon", "late"))
    // Turning one off in the app records it, as its notification does.
    check(!bundles.dismissWaiting("soon", hour, minute) && bundles.dismissWaiting("soon", 150 * minute, minute))
    check(bundles.snoozes(0L).single().getString("source") == "late" && bundles.dismissals().single().getString("how") == "upcoming")
    // "Desfazer" brings the same ring back: a postponed one as it was and an upcoming one, until it can no longer ring.
    check(bundles.undoDismissal("soon", 150 * minute, minute)!!.has(POSTPONED) && bundles.dismissals().isEmpty())
    check(bundles.snoozes(0L).map { it.getString("source") } == listOf("soon", "late") && bundles.undoDismissal("soon", 150 * minute, minute) == null)
    val lone = AlarmTurns(JSONObject().put("jobs", JSONArray(listOf(alarm("once", hour)))))
    check(lone.dismissWaiting("once", hour, minute) && lone.undoable().single().getString("id") == "once")
    check(AlarmTurns(JSONObject(lone.encode().toString())).undoDismissal("once", hour, 2 * hour) == null)
    check(lone.undoDismissal("once", hour, minute) != null && lone.jobs.single().getString("id") == "once")
    // One that waits behind the one that rings comes back to its place, however long the queue took; the one that rings does not leave.
    val behind = AlarmTurns(JSONObject().put("jobs", JSONArray(listOf(alarm("rings", minute), alarm("waits", 2 * minute), alarm("last", 3 * minute)))))
    behind.collect(ALARM, 3 * minute)
    behind.selectAlarm(3 * minute)
    fun AlarmTurns.queue() = waiting(ALARM).map { it.getString("source") }
    check(!behind.dismissWaiting("rings", minute, 40 * minute) && behind.dismissWaiting("waits", 2 * minute, 40 * minute) && behind.queue() == listOf("rings", "last"))
    check(AlarmTurns(JSONObject(behind.encode().toString())).run { undoDismissal("waits", 2 * minute, 41 * minute) != null && queue() == listOf("rings", "waits", "last") })
    check(bundles.dismissWaiting("soon", 150 * minute, minute))
    // Events already notified: the latest reminder of each one still ahead and unchanged.
    fun event(id: String, source: String, start: Long, details: JSONObject = JSONObject()) = JSONObject().put("id", id).put("source", source)
        .put("signature", "v1").put("reminder", details.put("start", start).put("end", start + hour))
    val notified = listOf(event("meeting:120", "meeting", 5 * hour), event("meeting:30", "meeting", 5 * hour), event("started", "meeting", hour),
        event("today", "holiday", hour, JSONObject().put("allDay", JSONObject())), event("moved", "late", 6 * hour).put("signature", "v0"),
        event("removed", "gone", 6 * hour))
    // A later reminder of the same occurrence takes the place of the earlier notification; another occurrence has its own.
    check(eventTag(notified[0]) == eventTag(notified[1]) && eventTag(notified[0]) != eventTag(notified[2]))
    // The app reads the event back from the notification, even when its id has colons; other notifications are not events.
    val eventJob = JSONObject().put("source", "google:a:b").put("reminder", JSONObject().put("start", hour))
    check(eventNotice(eventTag(eventJob)) == EventNotice(eventTag(eventJob), "google:a:b", hour))
    check(listOf(null, "life-alarm-notice:false:x:1", "life-event:x:0").all { eventNotice(it) == null })
    check(bundles.noticedEvents(notified, hour + minute).map { it.getString("id") } == listOf("today", "meeting:30"))
    // Two groups of alarms by how soon they ring. At 21:49, with a snooze for 21:52, one postponed to 22:29 and others postponed
    // to 10:00 of the next day, only the first two show, each in its group.
    fun noticed(id: String, at: Long, lead: Int = 120) = alarm(id, at).put("noticeLead", lead)
    fun clock(hours: Int, minutes: Int) = hours * hour + minutes * minute
    fun ids(jobs: List<JSONObject>) = jobs.map { it.getString("source") }
    fun groups(jobs: List<JSONObject>, now: Long) = jobs.map { it.getString("source") to alarmGroup(it.getLong("at"), now) }
    val night = clock(21, 49)
    val tomorrow = clock(34, 0)
    val morning = listOf("carrot" to clock(32, 45), "workout" to clock(32, 30), "bath" to clock(31, 0), "candle" to clock(31, 15))
    val shade = AlarmTurns()
    val shadeSources = JSONObject().put("cookie", "v1").put("movie", "v1").put("confirm", "v1")
    for ((id, _) in morning) shadeSources.put(id, "v1")
    val shadePlan = morning.map { (id, at) -> noticed(id, at) } + noticed("movie", clock(21, 59)) + noticed("confirm", tomorrow) + alarm("cookie", clock(21, 42))
    shade.replace(shadePlan, shadeSources, JSONObject(), clock(21, 0), 0L)
    shade.collect(ALARM, clock(21, 42))
    check(shade.finish(checkNotNull(shade.selectAlarm(clock(21, 42))), clock(21, 42), snooze = true) != null)
    check(shade.move("movie", clock(21, 59), clock(22, 29), night))
    for ((id, at) in morning) check(shade.move(id, at, tomorrow, night))
    check(groups(shade.enterGroups(night), night) == listOf("cookie" to NoticeGroup.NEAR, "movie" to NoticeGroup.LATER))
    // The postponed one moves to the first group at 21:59, once, even if the app restarted.
    check(shade.enterGroups(night).isEmpty() && shade.nextGroupChange(night) == clock(21, 59))
    val restarted = AlarmTurns(JSONObject(shade.encode().toString()))
    check(restarted.enterGroups(clock(21, 51)).isEmpty())
    check(ids(restarted.enterGroups(clock(21, 59))) == listOf("movie") && restarted.enterGroups(clock(21, 59)).isEmpty())
    // One in the queue is no longer to come: its notice, whose "Dispensar" does nothing then, leaves.
    check(AlarmTurns(JSONObject(shade.encode().toString())).run { collect(ALARM, clock(21, 52)) && "cookie" !in ids(ahead(clock(21, 51))) && "movie" in ids(ahead(clock(21, 51))) })
    // The ones of the next day come at 8:00, in the order of their own times, and change groups at 9:30.
    check(restarted.dismissWaiting("cookie", clock(21, 52), night) && restarted.dismissWaiting("movie", clock(22, 29), night))
    check(restarted.nextGroupChange(clock(23, 0)) == clock(32, 0))
    check(ids(restarted.enterGroups(clock(32, 0))) == listOf("bath", "candle", "workout", "carrot", "confirm"))
    check(restarted.nextGroupChange(clock(32, 0)) == clock(33, 30))
    check(groups(restarted.enterGroups(clock(33, 30)), clock(33, 30)).all { it.second == NoticeGroup.NEAR })
    check(restarted.nextGroupChange(clock(33, 30)) == null)
    // Snoozes that return together also keep the order of their own times.
    restarted.collect(ALARM, tomorrow)
    check(ids(restarted.waiting(ALARM)).first() == "bath")
    restarted.snoozeAll(checkNotNull(restarted.selectAlarm(tomorrow)), tomorrow)
    check(ids(restarted.snoozes(tomorrow)) == listOf("bath", "candle", "workout", "carrot", "confirm"))
    // An alarm without a notice never calls by itself, but shows with the others of its group; a longer notice is respected.
    val mixed = AlarmTurns(JSONObject().put("jobs", JSONArray(listOf(alarm("mute", hour), noticed("short", 80 * minute, 70), noticed("early", 5 * hour, 240)))))
    check(mixed.enterGroups(0L).isEmpty() && mixed.nextGroupChange(0L) == 10 * minute)
    check(ids(mixed.enterGroups(10 * minute)) == listOf("mute", "short") && mixed.enterGroups(10 * minute).isEmpty())
    // The notice itself still goes out when the plan showed the group a moment before.
    check(ids(mixed.enterGroups(10 * minute, setOf("short"))) == listOf("mute", "short"))
    check(ids(mixed.enterGroups(50 * minute)) == listOf("mute", "short") && ids(mixed.enterGroups(hour + minute)) == listOf("early"))
    // After an update Android drops the notifications: the same groups come back.
    shade.forgetGroups()
    check(ids(shade.enterGroups(night)) == listOf("cookie", "movie"))
    // One UI orders by the notification time: only the notifications out of place get another one, as few as possible.
    val clock = 100_000_000L
    check(noticeRankTimes(listOf(clock - 10, clock - 20, clock - 30), clock).isEmpty())
    check(noticeRankTimes(listOf(clock - 10, clock - 20, clock), clock) == mapOf(2 to clock - 21))
    check(noticeRankTimes(listOf(clock - 30, clock - 20, clock - 10), clock).size == 2)
    val old = clock - 13 * 3_600_000L
    check(noticeRankTimes(listOf(old, clock), clock) == mapOf(0 to clock, 1 to clock - 1))
    for (whens in listOf(listOf(5L, 5L, 5L), listOf(9L, 1L, 8L, 2L, 7L), listOf(1L, 2L, 3L, 4L)).map { it.map { time -> clock - 10 + time } }) {
        val changed = noticeRankTimes(whens, clock)
        val after = whens.mapIndexed { index, time -> changed[index] ?: time }
        check(after.zipWithNext().all { (newer, older) -> newer > older } && after.first() <= clock)
        check(noticeRankTimes(after, clock).isEmpty())
    }
    check(noticeTime(emptyList(), clock) == clock && noticeTime(listOf(clock - 5, clock - 9), clock) == clock - 10 && noticeTime(listOf(old), clock) == clock)
    // Everything of a group is older than the summary of the one above it, also one that arrives a moment later.
    for ((above, below) in NoticeGroup.entries.zipWithNext()) {
        check(noticeTime(emptyList(), below.newest(clock + 500)) < above.newest(clock) && noticeRankTimes(listOf(clock), below.newest(clock)).getValue(0) < above.newest(clock))
    }
    // Posted again, a notice stays only until its alarm rings or its event ends: Android counts its time from that moment.
    check(noticeLeft(clock + 5 * minute, clock) == 5 * minute && noticeLeft(clock, clock + hour) == 1L)
    fun lasting(start: Long, end: Long) = eventNoticeEnd(JSONObject().put("reminder", JSONObject().put("start", start).put("end", end)))
    check(lasting(clock, clock + 2 * hour) == clock + 2 * hour && lasting(clock, clock) == clock + hour && eventNoticeEnd(JSONObject()) == null)
    println("Grupos de notificações completos OK")
    // Event notification buttons: create, show as existing, ring natively, and hand over to the app's plan.
    val day = 10 * hour
    val agenda = AlarmTurns()
    val notice = alarm("meeting:2026-01-01:notification:120", day - 2 * hour).put("source", "meeting").put("mode", "notification")
    agenda.replace(listOf(notice), JSONObject().put("meeting", "v1"), JSONObject(), 0L, 0L)
    check(agenda.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(60 to false, 30 to false))
    check(agenda.quickChoices(notice, day, day - 40 * minute).map { it.minutes } == listOf(30))
    // The event's own alarms show, the two closest to its start; with one, the free lead is offered beside it.
    val own = { lead: Int -> alarm("meeting:2026-01-01:alarm:a$lead:$lead", day - lead * minute).put("source", "meeting:a$lead") }
    val withOwn = AlarmTurns()
    withOwn.replace(listOf(notice, own(30), alarm("other:2026-01-01:60", day - hour)), JSONObject(), JSONObject(), 0L, 0L)
    check(withOwn.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(60 to true, 30 to true))
    withOwn.replace(listOf(notice, own(30)), JSONObject(), JSONObject(), 0L, 0L)
    check(withOwn.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(60 to false, 30 to true))
    withOwn.replace(listOf(notice, alarm("quick-meeting:$day:60:5:2026-01-01:0", day - hour)), JSONObject(), JSONObject(), 0L, 0L)
    check(withOwn.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(60 to true, 30 to false))
    withOwn.replace(listOf(notice, own(90), own(45), own(20)), JSONObject(), JSONObject(), 0L, 0L)
    check(withOwn.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(45 to true, 20 to true))
    val template = JSONObject().put("snooze", 10).put("sound", "default").put("toneUri", "content://x").put("title", "x")
    val created = checkNotNull(agenda.addQuick(notice, day, 60, template, 0L))
    check(created.getLong("at") == day - hour && !created.has("toneUri") && !created.has("title"))
    check(agenda.addQuick(notice, day, 60, template, 0L) == null)
    check(agenda.quickChoices(notice, day, 0L).map { it.minutes to it.exists } == listOf(60 to true, 30 to false))
    // A new plan keeps it while the app has not saved it.
    agenda.replace(emptyList(), JSONObject(), JSONObject(), 0L, 0L)
    val quick = AlarmTurns(JSONObject(agenda.encode().toString()))
    check(quick.quickRequests().single().getLong("at") == day - hour)
    quick.collect(ALARM, day - hour)
    check(quick.finish(checkNotNull(quick.selectAlarm(day - hour)), day - hour, snooze = true, chosen = 30)?.snoozed?.getLong("at") == day - 30 * minute)
    check(quick.snoozes(day - hour).single().run { quick.move(getString("source"), getLong("at"), day - 20 * minute, day - hour) })
    // A snooze pushed into its alarm's pause ends, as when snoozing into it.
    val paused = AlarmTurns()
    paused.replace(listOf(alarm("pausado", day)), JSONObject().put("pausado", "v1"),
        JSONObject().put("pausado", JSONObject().put("startAt", day + 15 * minute).put("endBefore", day + hour)), 0L, 0L)
    paused.collect(ALARM, day)
    check(paused.snoozeAll(checkNotNull(paused.selectAlarm(day)), day).single().snoozed != null)
    check(paused.extendSnoozes(paused.snoozes(day).single().getLong("at"), 10, day) && paused.snoozes(day).isEmpty())
    check(agenda.acknowledgeQuick(setOf("meeting:$day:60:0")) && agenda.jobs.isEmpty() && agenda.quickRequests().isEmpty())
    // Turned off or moved on its notice before the app saves it: the app saves nothing, or only the new time, and it rings once.
    fun requested() = AlarmTurns().apply { replace(emptyList(), JSONObject(), JSONObject(), 0L, 0L); checkNotNull(addQuick(notice, day, 60, template, 0L)) }
    val key = "meeting:$day:60:0"
    fun saved(at: Long) = alarm("quick-$key:2026-01-01:0", at).put("source", "quick-$key")
    val savedSources = JSONObject().put("quick-$key", "v1")
    val refused = requested()
    check(refused.dismissPending("quick:$key", day - hour, snoozed = false, now = minute) && refused.quickRequests().isEmpty())
    val moved = requested()
    check(moved.move("quick:$key", day - hour, day - 30 * minute, minute))
    // Moved again after the app read it: the plan does not have that time, so Android's copy still rings.
    val crossed = AlarmTurns(JSONObject(moved.encode().toString()))
    check(crossed.move("quick:$key", day - 30 * minute, day, minute))
    for ((turns, rings) in listOf(moved to listOf(day - 30 * minute), crossed to listOf(day, day - 30 * minute))) {
        check(turns.quickRequests().single().getLong("at") == rings.first())
        turns.replace(listOf(saved(day - 30 * minute)), savedSources, JSONObject(), 2 * minute, 0L)
        // Saved with the plan itself: with the app ending right here, no second copy stays to ring after the first is turned off.
        val reopened = AlarmTurns(JSONObject(turns.encode().toString()))
        check(reopened.quickRequests().isEmpty() && reopened.jobs.map { it.getLong("at") } == rings)
    }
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
    fun notice(at: String, snoozed: Boolean, postponed: Boolean) =
        alarmNoticeText(checkNotNull(full.parse(at)).time, snoozed, postponed, stamp, format("HH:mm"), format("dd/MM"))
    check(notice("2026-12-10 16:00", snoozed = false, postponed = false) == "16:00")
    check(notice("2026-12-11 07:00", snoozed = false, postponed = false) == "11/12 · 07:00")
    check(notice("2026-12-10 12:10", snoozed = true, postponed = false) == "Até 12:10")
    check(notice("2026-12-10 13:00", snoozed = true, postponed = true) == "Deslocado para 13:00")
    fun due(at: String) = missedText(checkNotNull(full.parse(at)).time, stamp, format("HH:mm"), format("dd/MM"))
    check(listOf(due("2026-12-10 07:00"), due("2026-12-09 23:10"), due("2026-12-08 07:00")) ==
        listOf("Era para tocar às 07:00", "Era para tocar ontem às 23:10", "Era para tocar em 08/12 às 07:00"))
    check(sinceText(checkNotNull(full.parse("2026-12-09 23:10")).time, stamp, format("HH:mm"), format("dd/MM")) == "desde ontem, 23:10")
    // The time with its day (2026-12-10 is a Thursday), by the phone's zone: at 23:30 the day of UTC is already the next one.
    val lateNight = checkNotNull(full.parse("2026-12-10 23:30")).time
    fun moments(at: String, now: Long = stamp.time) = checkNotNull(full.parse(at)).time.let {
        listOf(screenMoment(it, now, format("HH:mm")), noticeMoment(it, now, format("HH:mm")), noticeMoment(it, now, format("HH:mm"), always = true))
    }
    check(moments("2026-12-10 18:30") == listOf("18:30", "18:30", "quinta-feira às 18:30"))
    check(moments("2026-12-10 23:45", lateNight) == listOf("23:45", "23:45", "quinta-feira às 23:45"))
    check(moments("2026-12-11 00:10", lateNight) == listOf("amanhã às 00:10", "sexta-feira às 00:10", "sexta-feira às 00:10"))
    check(moments("2026-12-12 07:00").distinct() == listOf("sábado às 07:00"))
    check(moments("2026-12-16 07:00").distinct() == listOf("quarta-feira às 07:00"))
    // A week away, the name of the day would be today's.
    check(moments("2026-12-17 07:00").distinct() == listOf("qui., 17/12 às 07:00"))
    check(listOf(false, true).map { returnMoment(stamp.time + 24 * hour, stamp.time, format("HH:mm"), notice = it) }.map { it.substringBefore(" às") } == listOf("amanhã", "sexta-feira"))
    check(returnMoment(stamp.time, stamp.time, format("HH:mm")) == "às ${format("HH:mm").format(stamp)}")
    check(moments("2026-12-09 14:00").drop(1) == listOf("quarta-feira às 14:00", "quarta-feira às 14:00"))
    // The notification of an event takes its new name, or the occurrence that left the series; without anything new it stays as it is.
    val shown = JSONObject().put("id", "aula:1:notification:30").put("source", "aula").put("title", "Aula").put("snooze", 5).put("reminder", timed("2026-12-10 16:00", "2026-12-10 17:00"))
    fun told(id: String, source: String, title: String) = JSONObject().put("id", "$id:0").put("source", source).put("title", title).put("reminder", timed("2026-12-10 16:00", "2026-12-10 17:00"))
    check(eventNow(shown, told("aula:1", "aula", "Aula")) == null)
    check(eventNow(shown, told("sala:1", "sala", "Sala 2"))?.run { getString("title") == "Sala 2" && getInt("snooze") == 5 && eventTag(this) != eventTag(shown) } == true)
    println("Horários e datas de lembretes OK")
    // The Air Domo panel: one alarm for all that waits, which the app's plan, the volume keys and the other alarms leave alone.
    val domo = AlarmTurns()
    val outro = alarm("casa", 1_000L).put("snooze", 10)
    domo.replace(listOf(outro), JSONObject().put("casa", "v1"), JSONObject(), 0L, 0L)
    val asked = domo.ringDomo(DOMO_APPROVE, 2_000L)
    domo.collect(ALARM, 2_500L)
    check(domo.ringDomo(DOMO_APPROVE, 3_000L).getString("id") == asked.getString("id") && domo.waiting(ALARM).size == 2)
    domo.replace(listOf(), JSONObject().put("casa", "v1"), JSONObject(), 3_000L, 0L)
    check(domo.waiting(ALARM).any(::domoAlarm))
    val house = checkNotNull(domo.selectAlarm(3_000L))
    check(domo.snoozeAll(house, 3_000L).size == 1 && domoAlarm(checkNotNull(domo.selectAlarm(3_000L))))
    check(domo.snoozeAll(checkNotNull(domo.selectAlarm(3_000L)), 3_000L).isEmpty())
    val volta = checkNotNull(domo.finish(checkNotNull(domo.selectAlarm(3_000L)), 3_000L, snooze = true, chosen = 60)?.snoozed)
    check(volta.getLong("at") == 3_000L + 60 * 60_000L && domo.snoozes(3_000L).first { !domoAlarm(it) }.getLong("at") == 3_000L + 10 * 60_000L)
    domo.collect(ALARM, volta.getLong("at"))
    check(domo.waiting(ALARM).single().let(::domoAlarm))
    // Nothing on the phone ends it: turned off, it snoozes, and "+30 min" does not reach it.
    val insiste = checkNotNull(domo.finish(domo.waiting(ALARM).single(), volta.getLong("at"), snooze = false)?.snoozed)
    check(insiste.getLong("at") == volta.getLong("at") + 5 * 60_000L && domo.dismissals().isEmpty())
    check(AlarmTurns(JSONObject(domo.encode().toString())).run {
        collect(ALARM, insiste.getLong("at"))
        val all = snoozeAll(waiting(ALARM).first(::domoAlarm), insiste.getLong("at"), everyTone = true).mapNotNull { it.snoozed }
        all.isNotEmpty() && all.none { domoAlarm(it) && extendSnoozes(it.getLong("at"), 30, insiste.getLong("at")) }
    })
    // Something else arrived during the snooze: it rings now. Solved or archived on the panel, it ends, also while it rings.
    check(domo.ringDomo(DOMO_APPROVE, 4_000_000L).getLong("at") == 4_000_000L && domo.jobs.count(::domoAlarm) == 1)
    domo.collect(ALARM, 4_000_000L)
    // In the queue or ringing it is never lost; asked for while Android armed nothing, after 30 minutes it is, and it is asked for again.
    check(domoAlarm(checkNotNull(domo.selectAlarm(4_000_000L))) && domo.domo(DOMO_APPROVE, 4_000_000L + hour) != null)
    val unheard = AlarmTurns().apply { ringDomo(DOMO_PAYMENT, 0L) }
    check(unheard.domo(DOMO_PAYMENT, 30 * minute) != null && unheard.domo(DOMO_PAYMENT, 31 * minute) == null)
    check(unheard.ringDomo(DOMO_PAYMENT, 31 * minute).getLong("at") == 31 * minute && unheard.jobs.size == 1 && unheard.nextDue(ALARM, 31 * minute) == 31 * minute)
    check(domo.endDomo(DOMO_APPROVE) && domo.jobs.none(::domoAlarm) && domo.selectAlarm(4_000_000L) == null && domo.dismissals().isEmpty())
    val waiting = checkNotNull(AirDomoWatch.parse("""{"items":[{"id":"a","name":"Maria Air Domo 16-18/12","reason":"r","text":"t","title":"Resposta pronta","sound":"aprovar"},{"id":"b","name":"Bia","sound":"outro"},{"name":"sem id"}]}""")).items
    check(waiting.map { it.sound } == listOf(DOMO_APPROVE, AttentionItem.NOTICE))
    check(domoTitle(waiting.take(1)) == "Resposta pronta · Maria" && domoTitle(waiting) == "Air Domo · 2 esperam você")
    // Only the panel's own empty list ends the alarms: another answer counts as none, and so does one that never finishes.
    check(AirDomoWatch.parse("""{"items":[]}""") == PanelAnswer(emptyList()) && listOf("{}", """{"ok":true}""", """{"items":null}""").all { AirDomoWatch.parse(it) == null })
    ServerSocket(0, 2, InetAddress.getLoopbackAddress()).use { panel ->
        fun answer(text: String) = panel.accept().apply {
            getInputStream().bufferedReader().run { while (!readLine().isNullOrEmpty()) Unit }
            getOutputStream().write("HTTP/1.1 200 OK\r\n$text".toByteArray())
        }
        thread(isDaemon = true) { runCatching {
            answer("Connection: close\r\n\r\n{\"items\":[],\"askAt\":1800000000000}").close()
            val slow = answer("X-Slow: ").getOutputStream()
            while (true) { slow.write(120); Thread.sleep(50) }
        } }
        val address = "http://127.0.0.1:${panel.localPort}"
        check(AirDomoWatch.ask(address) == PanelAnswer(emptyList(), askAt = 1_800_000_000_000L))
        val began = System.nanoTime()
        check(AirDomoWatch.ask(address, limit = 500L) == null && System.nanoTime() - began < 5_000_000_000L)
    }
    check(AirDomoWatch.parse("""{"items":[],"askAt":null}""") == PanelAnswer(emptyList()) && AirDomoWatch.parse("""{"items":[],"askAt":"logo"}""")?.askAt == null)
    // In the middle of a chat the phone stays on the line: it follows each news once, tries again what it could not, and hangs up when the chat ends.
    check(!checkNotNull(AirDomoWatch.parse("""{"items":[]}""")).talking && checkNotNull(AirDomoWatch.parse("""{"items":[],"talking":true}""")).talking)
    check(AirDomoLine.parse("""{"mark":"m1","talking":true}""") == LineAnswer("m1", true) && listOf("{}", "<html>", """{"error":"x"}""").all { AirDomoLine.parse(it) == null })
    fun onLine(says: List<LineAnswer?>, reached: List<Boolean> = emptyList()): Triple<List<String>, Int, Int> {
        val (heard, answers, follows) = Triple(mutableListOf<String>(), says.iterator(), reached.iterator())
        var (followed, rests) = 0 to 0
        AirDomoLine.listen({ heard += it; if (answers.hasNext()) answers.next() else null }, { followed++; !follows.hasNext() || follows.next() }, { rests++ })
        return Triple(heard, followed, rests)
    }
    check(onLine(listOf(LineAnswer("a", true), LineAnswer("a", true), LineAnswer("b", true), LineAnswer("b", false))) == Triple(listOf("", "a", "a", "b"), 2, 0))
    check(onLine(listOf(LineAnswer("a", true), null, LineAnswer("b", true), LineAnswer("b", true), LineAnswer("c", false)), listOf(true, false)) == Triple(listOf("", "a", "a", "a", "b"), 4, 2))
    // Without the panel for about a minute, it gives the phone its rest back.
    check(onLine(listOf(LineAnswer("a", true))) == Triple(listOf("") + List(12) { "a" }, 1, 12))
    check(AirDomoWatch.closed(listOf("air-domo:a", "air-domo:z", "air-domo-contact", "life-alarm-queue"), waiting) == listOf("air-domo:z"))
    // The panel can bring the next question forward, but never delay it, nor make the phone ask more than once a minute for it.
    fun next(askAt: Long?, hinted: Long = 0L, beforeReturn: Long = 0L) = AirDomoWatch.nextAsk(day, 5 * minute, askAt, hinted, beforeReturn)
    check(next(null) == (day + 5 * minute to false) && next(day + 2 * minute) == (day + 2 * minute to true) && next(day + 20_000L) == (day + 20_000L to true))
    check(next(day + 9 * minute).first == day + 5 * minute && next(day + 2 * minute, beforeReturn = day + minute) == (day + minute to false))
    check(next(day - minute).first == day + minute && next(day + 20_000L, hinted = day).first == day + minute && next(5L).first == day + 5 * minute)
    // The same time over and over: a few questions, a minute apart, and then the usual turn.
    val repeated = generateSequence(day + minute) { now -> AirDomoWatch.nextAsk(now, 5 * minute, day, now, 0L).first }.take(8).zipWithNext { a, b -> b - a }.toList()
    check(repeated.all { it >= minute } && repeated.last() == 5 * minute)
    // One failure, or a phone that just started, is no loss of contact.
    check(!AirDomoWatch.outOfTouch(day - 5 * minute, 1, hour, day) && AirDomoWatch.outOfTouch(day - 5 * minute, 2, hour, day))
    check(!AirDomoWatch.outOfTouch(day - 4 * minute, 3, hour, day) && !AirDomoWatch.outOfTouch(day - 8 * hour, 3, minute, day))
    // The list of prices is an alarm apart: it takes a longer snooze and another time, and a guest's never goes along.
    val priced = AlarmTurns().apply { ringDomo(DOMO_LIST, 0L); ringDomo(DOMO_APPROVE, 0L); collect(ALARM, 0L) }
    val snoozedBoth = priced.snoozeAll(checkNotNull(priced.selectAlarm(0L)), 0L, everyTone = true, chosen = 180).mapNotNull { it.snoozed }
    check(snoozedBoth.single(::domoList).getLong("at") == 3 * hour && snoozedBoth.single { !domoList(it) }.getLong("at") == 5 * minute)
    check(priced.move(domoSource(DOMO_LIST), 3 * hour, 26 * hour, minute) && priced.snoozes(minute).map { it.getLong("at") } == listOf(5 * minute, 26 * hour))
    // A guest's put off for as long as he wants, up to 2 days: what comes meanwhile rings by itself, and that one keeps its time.
    fun AlarmTurns.cases() = domos(DOMO_APPROVE, 0L).map { casesOf(it) to it.getLong("at") }
    fun asking(vararg open: String) = AlarmTurns().apply { check(followCases(DOMO_APPROVE, open.toList(), emptySet(), wake = false, 0L)); collect(ALARM, 0L); selectAlarm(0L) }
    fun AlarmTurns.follow(vararg open: String, at: Long, wake: Boolean = false, told: Set<String> = emptySet()) = followCases(DOMO_APPROVE, open.toList(), told, wake, at)
    val asks = asking("ana").apply { ringDomo(DOMO_PAYMENT, 0L); holdDomo(DOMO_LIST, 5 * hour, 0L) }
    check(!asks.follow("ana", at = 0L) && asks.finish(asks.waiting(ALARM).single(), 0L, snooze = true, chosen = 9 * 60)?.snoozed?.optBoolean(PUT_OFF) == true)
    check(asks.cases() == listOf(setOf("ana") to 9 * hour) && asks.domo(DOMO_PAYMENT, 0L)?.getLong("at") == 0L && asks.domo(DOMO_LIST, 0L)?.getLong("at") == 5 * hour)
    check(!asks.follow("ana", at = hour, wake = true) && asks.follow("ana", "bia", at = hour) && asks.reopened().cases() == listOf(setOf("ana") to 9 * hour, setOf("bia") to hour))
    asks.collect(ALARM, hour)
    // Another in the short snooze still rings at once, along with the one that was there.
    checkNotNull(asks.finish(checkNotNull(asks.selectAlarm(hour)), hour, snooze = true))
    check(asks.follow("ana", "bia", "caio", at = hour + minute) && asks.cases().toSet() == setOf(setOf("ana") to 9 * hour, setOf("bia", "caio") to hour + minute))
    // The one put off is back: both are one, and the one that rings stays. Solved, a case leaves; with the last, the alarm ends.
    asks.collect(ALARM, hour + minute)
    val calling = checkNotNull(asks.selectAlarm(hour + minute)).getString("id")
    asks.collect(ALARM, 9 * hour)
    check(asks.cases().single().first == setOf("ana", "bia", "caio") && asks.waiting(ALARM).single().run { getString("id") == calling && !has(PUT_OFF) })
    check(asks.follow("caio", at = 9 * hour) && asks.cases().single().first == setOf("caio") && asks.follow(at = 9 * hour) && asks.cases().isEmpty())
    // Solved on the panel, one put off never comes back. Lost with the phone off, it rings; and one that only waited for the panel, once it is back.
    val putOff = asking("ana").apply { finish(waiting(ALARM).single(), 0L, snooze = true, chosen = 60) }
    check(putOff.reopened().run { follow(at = minute) && jobs.isEmpty() } && putOff.reopened().run { follow("ana", at = 2 * hour) && cases() == listOf(setOf("ana") to 2 * hour) })
    val short = asking("ana").apply { finish(waiting(ALARM).single(), 0L, snooze = true) }
    check(short.reopened().run { !follow("ana", at = minute) } && short.reopened().run { follow("ana", at = minute, wake = true) && cases() == listOf(setOf("ana") to minute) })
    // One from the version before does not ring again for what it already told.
    val older = AlarmTurns().apply { ringDomo(DOMO_APPROVE, 0L); collect(ALARM, 0L); finish(waiting(ALARM).single(), 0L, snooze = true) }
    check(older.follow("ana", at = minute, told = setOf("ana", "solved")) && older.cases() == listOf(setOf("ana") to 5 * minute))
    // Moved on its card, it is put off too, never for more than 2 days. Along with a queue of common alarms, a guest waits only the usual.
    val source = domoSource(DOMO_APPROVE)
    check(!short.move(source, 5 * minute, 48 * hour + minute, 0L) && short.move(source, 5 * minute, 48 * hour, 0L) && short.follow("ana", "bia", at = minute) && short.cases().size == 2)
    check(AlarmTurns().run {
        replace(listOf(alarm("gym", 0L)), JSONObject().put("gym", "v1"), JSONObject(), 0L, 0L); follow("ana", at = 0L); collect(ALARM, 0L)
        snoozeAll(checkNotNull(selectAlarm(0L)), 0L, everyTone = true, chosen = 180).mapNotNull { it.snoozed }.associate { domoAlarm(it) to it.getLong("at") } == mapOf(true to 5 * minute, false to 3 * hour)
    })
    // In "Não perturbe", the one put off joins the one already kept when its time comes.
    val keptCases = putOff.reopened().apply { setQuiet(Quiet(false, false, emptySet(), setOf(DOMO_APPROVE), 0L), minute); follow("ana", "bia", at = minute); followQuiet(minute) }
    check(keptCases.kept().map(::casesOf) == listOf(setOf("bia")) && keptCases.followQuiet(hour) && keptCases.kept().map(::casesOf).single() == setOf("ana", "bia"))
    // Put off on the panel: it waits in silence, before it ever rang or from the middle of a ring, and once for each time.
    val held = AlarmTurns()
    check(held.holdDomo(DOMO_LIST, 5 * hour, 0L) != null && held.holdDomo(DOMO_LIST, 5 * hour, minute) == null && !held.collect(ALARM, hour) && held.nextDue(ALARM, hour) == 5 * hour)
    held.collect(ALARM, 5 * hour)
    check(held.selectAlarm(5 * hour) != null && held.holdDomo(DOMO_LIST, 7 * hour, 5 * hour) != null && held.waiting(ALARM).isEmpty() && held.snoozes(5 * hour).single().getLong("at") == 7 * hour)
    // What was put off on this phone counts until the panel knows; taken back there before its time, it rings; with its time over, it goes on as it is.
    fun turn(wish: Long, told: Long?, until: Long) = AirDomoWatch.listTurn(wish, told, until, hour)
    check(turn(0L, 3 * hour, 0L) == (3 * hour to false) && turn(2 * hour, 3 * hour, 3 * hour) == (2 * hour to false) && turn(minute, 3 * hour, 3 * hour) == (null to false))
    check(turn(0L, null, 3 * hour) == (null to true) && turn(0L, null, minute) == (null to false) && turn(0L, null, 0L) == (null to false))
    val prices = checkNotNull(AirDomoWatch.parse("{\"items\":[{\"id\":\"p\",\"name\":\"Preços do domo\",\"title\":\"Preço\",\"sound\":\"lista\",\"until\":9}],\"list\":{\"title\":\"Preços do domo\",\"text\":\"4 noites\",\"own\":5,\"until\":null,\"limit\":20}}"))
    check(prices.items.single().run { sound == DOMO_LIST && until == 9L } && domoTitle(prices.items) == "Preços do domo")
    check(prices.list == PriceList("Preços do domo", "4 noites", 5L, null, 20L) && PriceList.of(JSONObject(checkNotNull(prices.list).copy(until = 9L).encode()))?.until == 9L)
    ServerSocket(0, 2, InetAddress.getLoopbackAddress()).use { panel ->
        val told = mutableListOf<String>()
        val listening = thread(isDaemon = true) { runCatching {
            for (answer in listOf("200 OK", "409 Conflict", "502 Bad Gateway")) panel.accept().use { socket ->
                val reader = socket.getInputStream().bufferedReader()
                val head = generateSequence { reader.readLine()?.takeIf(String::isNotEmpty) }.toList()
                val body = CharArray(head.first { it.startsWith("Content-Length", ignoreCase = true) }.substringAfter(": ").toInt())
                reader.read(body)
                told += head.first() + " " + head.any { it == "x-painel: 1" } + " " + String(body)
                socket.getOutputStream().write("HTTP/1.1 $answer\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}".toByteArray())
            }
        } }
        val answers = List(3) { tellPrivately("http://127.0.0.1:${panel.localPort}/api/prices/later", "{\"until\":7}", ANSWER_LIMIT, "x-painel" to "1") }
        listening.join()
        check(answers == listOf(true, false, null) && told.toSet() == setOf("POST /api/prices/later HTTP/1.1 true {\"until\":7}"))
    }
    println("Despertador do Air Domo OK")

    // The Life's server: only its own whole answer counts, and it is asked as the app asks it.
    check(LifeServerWatch.parse("""{"line":"a1","mark":7}""") == ServerMark("a1", 7L))
    check(listOf("", "[]", """{"error":"x"}""", """{"line":"a1"}""").all { LifeServerWatch.parse(it) == null })
    ServerSocket(0, 2, InetAddress.getLoopbackAddress()).use { server ->
        val request = mutableListOf<String>()
        val told = thread(isDaemon = true) { runCatching {
            for (answer in listOf("200 OK", "400 Bad Request")) server.accept().use { socket ->
                val reader = socket.getInputStream().bufferedReader()
                generateSequence { reader.readLine()?.takeIf(String::isNotEmpty) }.toCollection(request)
                socket.getOutputStream().write("HTTP/1.1 $answer\r\nConnection: close\r\n\r\n{\"line\":\"a1\",\"mark\":7}".toByteArray())
            }
        } }
        val address = "http://127.0.0.1:${server.localPort}/"
        check(LifeServerWatch.ask(address) == ServerMark("a1", 7L) && LifeServerWatch.ask(address) == null)
        told.join()
        check(request.first().startsWith("GET /api/troca/marca ") && request.any { it.equals("x-life: 1", ignoreCase = true) })
    }
    // It calls the app for another database, for something new and for what the server does not know of the alarms, and for nothing else.
    val far = AlarmTurns()
    var farPlan = listOf(alarm("work", day + hour), alarm("gym", day + 2 * hour))
    val farSources = JSONObject().put("work", "v1").put("gym", "v1")
    var known = ServerKnown("https://life.teste:10443/", "a1", 7L, far.heldMark())
    fun behind(line: String = "a1", mark: Long = 7L) = LifeServerWatch.behind(known, ServerMark(line, mark), far.heldMark())
    /** The app sends the plan and tells the server how the alarms are. */
    fun renew(now: Long, mark: Long = known.cursor) { far.replace(farPlan, farSources, JSONObject(), now, 0L); known = known.copy(cursor = mark, held = far.heldMark()) }
    renew(day)
    check(!behind() && !behind(mark = 3L) && behind(line = "b2") && behind(mark = 8L))
    renew(day, mark = 8L)
    check(!behind(mark = 8L))
    // Moved, turned off, brought back, snoozed and let go of: each one is to tell, once. The renewal itself, twice over, and the time that goes by are not.
    val steps = listOf<(Long) -> Boolean>(
        { now -> far.move("work", day + hour, day + 90 * minute, now) }, 
        // Turned off, the agenda skips it.
        { now -> far.dismissWaiting("gym", day + 2 * hour, now).also { farPlan = farPlan.take(1) } },
        { now -> far.undoDismissal("gym", day + 2 * hour, now) != null },
        // A moved ring that begins to ring at its time is as it was told; its snooze is not.
        { now -> far.collect(ALARM, now) && !behind() && far.finish(checkNotNull(far.selectAlarm(now)), now, snooze = true) != null },
        { now -> far.cancelSnooze("work", now) })
    for ((index, step) in steps.withIndex()) {
        val now = if (index < 3) day + index * minute else day + (90 + index) * minute
        check(step(now)) { "Passo $index" }
        check(behind()) { "Passo $index não conta" }
        renew(now + 1_000L)
        check(!behind())
        renew(now + 2_000L)
        check(!behind() && AlarmTurns(JSONObject(far.encode().toString())).heldMark() == known.held)
    }
    // The panel's alarm is no word for the server.
    far.ringDomo(DOMO_APPROVE, day + 100 * minute)
    check(!behind())

    // One renewal at a time; what the server has during its own takes one more at its end, and only one.
    val renewals = RenewalTurns()
    check(renewals.asked(845) && renewals.start(842) && renewals.asked(845) && !renewals.start(845) && renewals.current == 842)
    check(!renewals.asked(845) && !renewals.askedMeanwhile() && renewals.end(842) && renewals.current == 845)
    check(!renewals.asked(845) && !renewals.asked(845))
    check(renewals.end(845) && renewals.askedMeanwhile() && !renewals.askedMeanwhile() && renewals.current == null && renewals.asked(845))
    // Stopped by Android while it waits, it leaves the other one alone.
    check(renewals.start(845) && !renewals.start(842) && renewals.runs(842) && !renewals.end(842) && renewals.current == 845 && !renewals.runs(842) && renewals.end(845))
    println("Novidades do servidor do Life OK")
    quiet()
    println("Fila persistente: recuperação, ordem, soneca, deduplicação e lembretes em lote OK")
}

/** "Não perturbe": what it keeps, for how long, and that all of it rings when it ends. */
private fun quiet() {
    val minute = 60_000L
    val hour = 60 * minute
    val everything = Quiet(standalone = true, agendas = true, except = emptySet(), domo = domoKinds.toSet(), until = 0L)
    val onlyAgendas = everything.copy(standalone = false, domo = emptySet())
    fun of(agenda: String, id: String, at: Long) = alarm(id, at).put(AGENDA, agenda)
    fun signed(jobs: List<JSONObject>) = JSONObject().apply { for (job in jobs) put(job.getString("source"), "v1") }
    fun turns(vararg jobs: JSONObject) = AlarmTurns().apply { armed(true, 1L); replace(jobs.toList(), signed(jobs.toList()), JSONObject(), 0L, 0L) }
    fun AlarmTurns.reopened() = AlarmTurns(JSONObject(encode().toString()))
    fun AlarmTurns.queue() = waiting(ALARM).map { it.getString("source") }
    fun AlarmTurns.keeps() = kept().map { it.getString("source") }
    fun AlarmTurns.ring(now: Long, snooze: Int? = null) = checkNotNull(finish(checkNotNull(selectAlarm(now)), now, snooze != null, snooze))

    // Only what he marked is kept: the others ring in their time.
    fun rings(quiet: Quiet) = turns(alarm("solo", hour), of("work", "meeting", hour), of("home", "dinner", hour), of("unassigned", "loose", hour)).run {
        checkNotNull(addQuick(alarm("trip:notice", 0L).put("source", "trip"), 2 * hour - minute, 60, JSONObject(), 0L))
        for (kind in domoKinds) ringDomo(kind, hour)
        check(setQuiet(quiet, 0L) && collect(ALARM, hour) && queue().size + keeps().size == 8)
        queue().map { if (it.startsWith(QUICK)) QUICK else it }.toSet()
    }
    val panel = domoKinds.map(::domoSource).toSet()
    val commitments = setOf("meeting", "dinner", "loose")
    check(rings(everything).isEmpty() && rings(onlyAgendas) == panel + "solo" + QUICK)
    check(rings(everything.copy(agendas = false)) == commitments && rings(everything.copy(agendas = false, except = setOf("work"))) == commitments)
    check(rings(everything.copy(except = setOf("work", "unassigned"))) == setOf("meeting", "loose"))
    for (kind in domoKinds) check(rings(everything.copy(domo = panel.indices.map(domoKinds::get).toSet() - kind)) == setOf(domoSource(kind)))
    check(turns().run { !setQuiet(everything.copy(standalone = false, agendas = false, domo = emptySet()), 0L) && !setQuiet(everything.copy(until = hour), hour) && quiet == null })

    // With somebody waiting, its end is a ring for Android; without anybody, or for one that comes in silence, it only has to wake.
    val alone = turns(alarm("solo", hour)).apply { setQuiet(everything.copy(until = 2 * hour), 0L) }
    check(alone.nextDue(ALARM, 0L) == 2 * hour && alone.nextQuiet(0L) == hour)
    check(alone.followQuiet(hour) && alone.queue().isEmpty() && alone.keeps() == listOf("solo") && alone.retryAt(ALARM, hour, ringing = false) == null)
    check(alone.nextDue(ALARM, hour) == 2 * hour && alone.nextQuiet(hour) == null && alone.ahead(hour).isEmpty() && alone.held(hour).size == 1)
    check(turns(alarm("solo", 3 * hour)).run { setQuiet(everything.copy(until = 2 * hour), 0L) && nextDue(ALARM, 0L) == 3 * hour && nextQuiet(0L) == 2 * hour })
    check(turns(alarm("solo", hour)).run { setQuiet(everything, 0L) && nextDue(ALARM, 0L) == null && nextQuiet(0L) == hour && followQuiet(hour) && nextQuiet(hour) == null && nextDue(ALARM, hour) == null })

    // The notice of one that rings after the end comes out while it is on: it makes no sound either, but does not say that it will not ring.
    check(turns(alarm("solo", 3 * hour), of("work", "meeting", 3 * hour)).run { setQuiet(onlyAgendas.copy(until = 2 * hour), 0L) && jobs.none(::silenced) && jobs.single(::marked).getString("source") == "meeting" })

    // The notification of an event says which of its alarms will not ring: one its button made, one it already had, but not one that rings with another.
    val notice = alarm("trip:notification", 0L).put("source", "trip")
    val time = SimpleDateFormat("HH:mm", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
    fun tripWith(vararg others: JSONObject) = turns(*others).apply { setQuiet(everything.copy(agendas = false, until = 5 * hour), 0L); addQuick(notice, 6 * hour, 60, JSONObject(), 0L); addQuick(notice, 5 * hour, 30, JSONObject(), 0L) }
    fun AlarmTurns.says(start: Long) = silentChoices(quickChoices(notice, start, 0L), time)
    val trip = tripWith()
    check(trip.says(5 * hour) == " · despertador das 04:30 em Não perturbe" && trip.says(6 * hour).isEmpty() && trip.addQuick(notice, 5 * hour, 60, JSONObject(), 0L) != null)
    check(trip.says(5 * hour) == " · despertadores das 04:00 e 04:30 em Não perturbe" && trip.reopened().apply { followQuiet(4 * hour) }.says(5 * hour) == trip.says(5 * hour))
    check(tripWith(of("work", "meeting", 4 * hour), alarm("solo", 4 * hour)).says(5 * hour) == " · despertador das 04:30 em Não perturbe" && trip.run { endQuiet(0L); says(5 * hour) }.isEmpty())

    // Due in the very minute it ends, it rings as always; a minute before, it was kept and says when it was due.
    val edge = turns(alarm("before", 2 * hour - minute), alarm("edge", 2 * hour)).apply { setQuiet(everything.copy(until = 2 * hour), 0L); followQuiet(2 * hour - minute) }
    check(edge.nextDue(ALARM, 2 * hour - minute) == 2 * hour && edge.collect(ALARM, 2 * hour) && edge.quiet == null)
    check(edge.queue() == listOf("before", "edge") && edge.waiting(ALARM).map { RingingAlarm(it).missedAt } == listOf(2 * hour - minute, null))

    // What was due while Android refused the alarms is lost, as without it: he does not hear of it now nor at the end.
    check(turns(alarm("solo", hour)).run { armed(false, 0L); setQuiet(everything, 0L) && !followQuiet(2 * hour) && kept().isEmpty() && nextQuiet(2 * hour) == null })

    // Turned off, all of them ring, one by one, by their times, and the ones with their own tone last.
    val many = turns(*(29 downTo 0).map { alarm("a$it", hour + it * minute).apply { if (it % 10 == 0) put("sound", "custom") } }.toTypedArray())
    check(many.setQuiet(everything, 0L) && many.collect(ALARM, 2 * hour) && many.selectAlarm(2 * hour) == null && many.kept().size == 30)
    many.endQuiet(2 * hour)
    val (own, standard) = (0..29).partition { it % 10 == 0 }
    check(many.queue().size == 30 && (0..29).map { checkNotNull(many.ring(2 * hour).job).getString("source") } == (standard + own).map { "a$it" })

    // The one that rings stops if he marked it, and goes on if he did not.
    val ringing = turns(alarm("solo", hour), of("work", "meeting", hour + 1)).apply { collect(ALARM, hour + 1); check(presented(checkNotNull(selectAlarm(hour + 1)))) }
    check(ringing.reopened().run { setQuiet(onlyAgendas, hour + minute) && keeps() == listOf("meeting") && waiting(ALARM).single().has(RING_UNTIL) })
    check(ringing.reopened().run { setQuiet(everything.copy(agendas = false), hour + minute) && queue() == listOf("meeting") && kept().single().run { getString("source") == "solo" && !has(RING_UNTIL) && !has(PRESENTED) } })
    // Also a snooze that came into the queue with it, before its own time, and one of the panel there for long.
    val early = turns(alarm("nap", 50 * minute), alarm("solo", hour)).apply { ringDomo(DOMO_APPROVE, 21 * minute); for (now in listOf(21 * minute, 50 * minute)) collect(ALARM, now)
        finish(alarm("nap", 50 * minute), 50 * minute, snooze = true, chosen = 18); collect(ALARM, hour) }
    check(early.queue().size == 3 && early.setQuiet(everything.copy(until = 65 * minute), 61 * minute) && !early.collect(ALARM, 64 * minute) && early.queue().isEmpty())
    check(early.collect(ALARM, 65 * minute) && early.queue().toSet() == setOf("nap", "solo", domoSource(DOMO_APPROVE)) && early.waiting(ALARM).none { it.getString("source") == "nap" && it.has(MISSED) })

    // A snooze that is due is kept as any other. One he marked is not dragged by one that rings, nor by its snooze, not even to after the end.
    for (until in listOf(65 * minute, 0L)) {
        val snoozed = turns(of("work", "meeting", 50 * minute), alarm("solo", hour)).apply { collect(ALARM, 50 * minute); ring(50 * minute, snooze = 18) }
        check(snoozed.setQuiet(onlyAgendas.copy(until = until), 55 * minute) && snoozed.collect(ALARM, hour) && snoozed.queue() == listOf("solo"))
        snoozed.finish(checkNotNull(snoozed.selectAlarm(hour)), hour, snooze = true)
        check(snoozed.snoozes(hour).map { it.getString("source") to it.getLong("at") } == listOf("meeting" to 68 * minute, "solo" to 70 * minute))
        check(snoozed.collect(ALARM, 68 * minute) && (if (until == 0L) snoozed.keeps() == listOf("meeting") else snoozed.queue().contains("meeting")))
    }

    // The same alarm of three days waits as one, of the last day, and the plan does not bring the others back.
    val days = (1..3).map { alarm("pill$it", it * 24 * hour).put("source", "pill") }
    val daily = turns(*days.toTypedArray()).apply { setQuiet(everything, 0L); for (day in 1..3) followQuiet(day * 24 * hour) }
    daily.replace(days, signed(days), JSONObject(), 73 * hour, 0L)
    check(daily.jobs.single().run { getString("id") == "pill3" && optBoolean(KEPT) })

    // A plan takes away what he edited, turned off, deleted, paused or finished, and leaves the rest, as its alarm is now.
    val key = "solo@$hour"
    val tomorrow = alarm("solo-next", 25 * hour).put("source", "solo")
    fun planned(signature: String? = "v1", verdict: Any? = null, pauses: JSONObject = JSONObject(), rings: List<JSONObject> = listOf(tomorrow)) = alone.reopened().apply {
        replace(rings, JSONObject().apply { signature?.let { put("solo", it) } }, pauses, hour + minute, 0L,
            JSONObject().apply { verdict?.let { put(key, it) } })
        followQuiet(hour + minute)
    }
    check(planned().keeps() == listOf("solo") && planned("v2", true).keeps() == listOf("solo"))
    check(planned("v2").run { keeps().isEmpty() && jobs.single().getLong("at") == 25 * hour } && planned(null, rings = emptyList()).jobs.isEmpty() && planned(verdict = false).keeps().isEmpty())
    check(planned(pauses = JSONObject().put("solo", JSONObject().put("startAt", 0L).put("endBefore", 2 * hour))).keeps().isEmpty())
    val finished = planned(verdict = "finished")
    check(finished.keeps().isEmpty() && finished.undoDismissal("solo", hour, hour + 2 * minute) != null && finished.keeps() == listOf("solo"))
    check(planned(verdict = alarm("solo", hour).put("sound", "silent"), rings = emptyList()).kept().single().getString("sound") == "silent")
    // Of a record that takes the place of another, it goes on, with its notification by the new name, and rings at the end. A snooze too.
    val apart = alarm("apart", hour)
    fun AlarmTurns.takenOver() = apply { keptShown(); replace(emptyList(), JSONObject().put("apart", "v1"), JSONObject(), hour + minute, 0L, JSONObject().put(key, apart)) }
    check(alone.reopened().takenOver().run { kept().single().run { getString("id") == "apart" && !has(KEPT_SHOWN) } && collect(ALARM, 2 * hour) && queue() == listOf("apart") })
    val napping = turns(alarm("solo", hour)).apply { collect(ALARM, hour); ring(hour, snooze = 10); setQuiet(everything, hour); followQuiet(hour + 10 * minute) }
    val nap = napping.kept().single().getString("id").substringAfter(":snooze:")
    check(napping.takenOver().kept().single().getString("id") == "apart:snooze:$nap")
    // Now of an agenda that rings, or no longer of one that did not, it follows it at once.
    val moved = turns(of("work", "meeting", hour)).apply { setQuiet(everything.copy(except = setOf("home")), 0L); followQuiet(hour) }
    fun AlarmTurns.goesTo(agenda: String) = replace(emptyList(), JSONObject().put("meeting", "v1"), JSONObject(), hour + minute, 0L, JSONObject().put("meeting@$hour", of(agenda, "meeting", hour)))
    check(moved.run { goesTo("other"); followQuiet(hour + minute); keeps().size == 1 } && moved.run { goesTo("home"); followQuiet(hour + minute) && queue() == listOf("meeting") })

    // Dismissed, it does not ring at the end nor comes with the plan. "Desfazer" keeps it again, with its notification, or rings it if all is over.
    val dismissed = alone.reopened().apply { keptShown(); check(dismissWaiting("solo", hour, hour + minute)) }.reopened()
    check(dismissed.reopened().run { replace(listOf(tomorrow), JSONObject().put("solo", "v1"), JSONObject(), hour + 2 * minute, 0L); collect(ALARM, 2 * hour); queue().isEmpty() && quiet == null })
    check(dismissed.reopened().run { undoDismissal("solo", hour, hour + 2 * minute) != null && !followQuiet(hour + 2 * minute) && kept().single().run { !has(KEPT_SHOWN) } })
    check(dismissed.reopened().run { endQuiet(hour + 2 * minute); undoDismissal("solo", hour, hour + 3 * minute) != null && followQuiet(hour + 3 * minute) && queue() == listOf("solo") && kept().isEmpty() })

    // Changed while on: another time only moves the end, and what is no longer marked rings now. On again, it keeps what it had let go.
    val changed = turns(alarm("solo", hour), of("work", "meeting", hour)).apply { setQuiet(everything.copy(until = 2 * hour), 0L); followQuiet(hour) }
    check(changed.run { setQuiet(everything.copy(until = 5 * hour), hour + minute) && kept().size == 2 && nextDue(ALARM, hour) == 5 * hour })
    check(changed.run { setQuiet(onlyAgendas, hour + 2 * minute) && queue() == listOf("solo") && keeps() == listOf("meeting") && waiting(ALARM).single().getLong(MISSED) == hour })
    check(changed.run { endQuiet(hour + 3 * minute); selectAlarm(hour + 3 * minute); queue().size == 2 && kept().isEmpty() })
    check(changed.run { setQuiet(everything, hour + 4 * minute) && queue().isEmpty() && kept().size == 2 })

    // Three hours go on being three hours when he moves the clock, forward or back, and what is kept stays. With the clock behind since the
    // phone started, getting it right does not put the end off. On another phone there is nothing of it.
    val timed = turns(alarm("solo", 7 * hour)).apply { followClock(1L, 1, 2 * hour, 6 * hour); setQuiet(everything.copy(until = 9 * hour), 6 * hour); followQuiet(7 * hour); check(!followClock(1L, 1, 3 * hour, 7 * hour)) }
    fun AlarmTurns.clock(start: Int, sinceStart: Long, now: Long, installation: Long = 1L) = followClock(installation, start, sinceStart, now).also { followQuiet(now) }
    for (now in listOf(12 * hour, 2 * hour)) timed.reopened().run {
        check(clock(1, 3 * hour + 10 * minute, now + 10 * minute) && quiet?.until == now + 2 * hour && keeps() == listOf("solo"))
        check(collect(ALARM, now + 2 * hour) && quiet == null && queue() == listOf("solo"))
    }
    check(timed.reopened().run { armed(false, 7 * hour); clock(1, 3 * hour, 12 * hour) && quiet?.until == 14 * hour })
    for (right in listOf(8 * hour, 10 * hour)) check(timed.reopened().run {
        clock(2, minute, hour)
        val behind = keeps().size == 1 && quiet?.until == 9 * hour
        clock(2, 2 * minute, right)
        behind && if (right < 9 * hour) keeps().size == 1 && quiet?.until == 9 * hour else quiet == null && queue() == listOf("solo")
    })
    check(timed.reopened().run { clock(1, minute, 7 * hour, installation = 2L) && quiet == null && jobs.isEmpty() })

    // Kept for hours, with the alarms refused for a while, or with the phone off in the middle of another ring, it is still there and rings.
    val long = turns(alarm("solo", hour), of("work", "meeting", 2 * hour)).apply { setQuiet(everything.copy(agendas = false, until = 7 * hour), 0L); followQuiet(hour); collect(ALARM, 2 * hour); check(presented(checkNotNull(selectAlarm(2 * hour)))); armed(false, 3 * hour); armed(true, 4 * hour) }
    check(long.reopened().run { collect(ALARM, 6 * hour, ringing = false) && jobs.single().optBoolean(KEPT) })
    // Android gets the clock before the queue when it starts: it is let go first.
    val off = long.reopened()
    check(off.followQuiet(8 * hour) && off.collect(ALARM, 8 * hour, ringing = false) && off.queue() == listOf("solo") && checkNotNull(off.selectAlarm(8 * hour)).getLong(RING_UNTIL) == 8 * hour + 5 * minute)
    // Its turn ended just as it was turned on: what comes back is a snooze as any other, silent only if it is due then.
    val last = turns(alarm("solo", hour)).apply { collect(ALARM, hour); selectAlarm(hour); setQuiet(everything, hour + minute); keptShown() }
    val next = checkNotNull(last.finish(alarm("solo", hour), hour + minute, snooze = true, byUser = false)?.snoozed)
    check(!next.has(KEPT) && !next.has(KEPT_SHOWN) && last.snoozes(hour + minute).size == 1 && last.collect(ALARM, next.getLong("at")) && last.kept().size == 1)
    // Swiped away, the notification of one kept is only back when Android drops them all.
    check(last.apply { keptShown() }.reopened().run { kept().single().has(KEPT_SHOWN) && !apply { forgetGroups() }.kept().single().has(KEPT_SHOWN) })

    // The panel: another case of the same kind is the same alarm, solved there it is gone, put off there it leaves and is kept again when due.
    val case = turns().apply { setQuiet(everything, 0L); ringDomo(DOMO_APPROVE, hour); followQuiet(hour) }
    val id = case.kept().single().getString("id")
    check(case.ringDomo(DOMO_APPROVE, 2 * hour).getString("id") == id && !case.followQuiet(2 * hour) && case.domo(DOMO_APPROVE, 3 * hour) != null)
    check(case.apply { keptShown() }.reopened().run { !followQuiet(2 * hour) && kept().single().has(KEPT_SHOWN) && !ringDomo(DOMO_APPROVE, 2 * hour).has(KEPT_SHOWN) })
    check(case.reopened().run { endDomo(DOMO_APPROVE) && kept().isEmpty() } && case.reopened().run { endQuiet(4 * hour); !collect(ALARM, 4 * hour) && queue().size == 1 && !waiting(ALARM).single().has(MISSED) })
    check(case.holdDomo(DOMO_APPROVE, 5 * hour, 4 * hour) != null && case.kept().isEmpty() && case.nextQuiet(4 * hour) == 5 * hour && case.followQuiet(5 * hour) && case.kept().size == 1)

    // On, changed, with one more kept, and off: each is news for the server, and nothing else is.
    val told = turns(alarm("solo", hour))
    val marks = listOf<AlarmTurns.() -> Unit>({ }, { setQuiet(everything, 0L) }, { setQuiet(everything.copy(until = 2 * hour), 0L) }, { followQuiet(hour) }, { endQuiet(hour) }).map { step ->
        step(told)
        told.heldMark().also { mark -> check(!told.followQuiet(told.kept().lastOrNull()?.getLong("at") ?: 0L) && told.heldMark() == mark && told.reopened().heldMark() == mark) }
    }
    check(marks.toSet().size == marks.size)
    println("Não perturbe OK")
}
