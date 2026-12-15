package expo.modules.lifealarm

import org.json.JSONArray
import org.json.JSONObject

internal class RingingAlarm(val job: JSONObject) {
    val id: String = job.getString("id")
    val at: Long = job.getLong("at")
    val title: String = job.optString("title", "Despertador")
    val commandKey = "$id:$at"
    val ringMillis: Long = job.optInt("ringMinutes", 5).coerceIn(1, 24 * 60 - 1) * 60_000L

}

internal fun snoozeMinutes(job: JSONObject, key: String = "snooze") = job.optInt(key, 10).coerceIn(1, 24 * 60 - 1)

internal const val MAX_DELAY = 30 * 60_000L
internal const val AWAITING = "awaiting"
internal const val RING_UNTIL = "ringUntil"
internal const val PRESENTED = "presented"
/** The app's default snooze, used when the alarms snoozed together have different snoozes. */
internal const val GROUP_SNOOZE = "groupSnooze"
/**
 * The original time of an upcoming alarm the user postponed. It waits like a snooze, but on its own: another alarm
 * that rings neither brings it along nor changes its time.
 */
internal const val POSTPONED = "postponedFrom"
/**
 * The notification times to change so that a group lists the nearest first: [whens] are the current times, in the order
 * the group should have, and the result maps each one out of place to its new time. Samsung's One UI orders a group by
 * that time, newest on top, and ignores the sort key. As few as possible change, because Android drops an app's updates
 * beyond about five a second. Times stay recent, since Android withholds the pop-up of a notification with an old one.
 */
internal fun noticeRankTimes(whens: List<Long>, now: Long): Map<Int, Long> {
    if (whens.isEmpty()) return emptyMap()
    // The longest run already in order that leaves a millisecond for each notification between the ones it keeps.
    val length = IntArray(whens.size)
    val previous = IntArray(whens.size) { -1 }
    for (i in whens.indices) {
        if (now - whens[i] >= i) length[i] = 1
        for (j in 0 until i) if (length[j] > 0 && whens[j] - whens[i] >= i - j && length[j] + 1 > length[i]) {
            length[i] = length[j] + 1
            previous[i] = j
        }
    }
    val kept = mutableSetOf<Int>()
    var last = whens.indices.maxByOrNull { length[it] }!!
    if (length[last] > 0) while (last >= 0) { kept.add(last); last = previous[last] }
    if (kept.size == whens.size) return emptyMap()
    val changed = mutableMapOf<Int, Long>()
    var time = now + 1
    for (i in whens.indices) {
        time = if (i in kept) whens[i] else (time - 1).also { changed[i] = it }
    }
    return if (changed.values.all { it >= now - NOTICE_RECENT }) changed else whens.indices.associateWith { now - it }
}

/** The time of a new notification that goes below the ones of its group with a nearer ring or event, whose times are [nearer]. */
internal fun noticeTime(nearer: List<Long>, now: Long): Long =
    nearer.minOrNull()?.let { minOf(it - 1, now) }?.takeIf { it >= now - NOTICE_RECENT } ?: now
private const val NOTICE_RECENT = 12 * 60 * 60_000L

/** How far ahead the notifications' group of upcoming alarms reaches; the list's buttons keep 12 hours (dismissWindow). */
internal const val UPCOMING_WINDOW = 2 * 60 * 60_000L
/** How long a dismissed alarm stays in the recent list; older ones go when another is dismissed. */
internal const val DISMISSAL_KEEP = 12 * 60 * 60_000L

internal fun objects(array: JSONArray) = (0 until array.length()).mapNotNull(array::optJSONObject)
internal fun inPause(at: Long, pause: JSONObject?) = pause != null &&
    at >= pause.optLong("startAt", Long.MIN_VALUE) && at < pause.optLong("endBefore", Long.MAX_VALUE)

/** [job]: the alarm that was handled; [snoozed]: its next turn, when it returns. */
internal data class AlarmFinish(val snoozed: JSONObject?, val job: JSONObject? = null)

/**
 * An alarm with a tone other than the standard one. It rings last in its queue, always with its own sound,
 * and only an action on the screen handles it: the volume keys do nothing.
 */
// The tone's address stays in the presentation storage; the sound choice alone marks it.
internal fun customTone(job: JSONObject) = job.optString("sound") == "custom"

/** "10 min", "1 h", "1 h 30 min". */
internal fun snoozeLength(minutes: Int): String = when {
    minutes < 60 -> "$minutes min"
    minutes % 60 == 0 -> "${minutes / 60} h"
    else -> "${minutes / 60} h ${minutes % 60} min"
}

/**
 * What the alarm screen says for 2 seconds after the user handles the last alarm of the queue:
 * a headline with the result ("Volta às 07:20" or "Desativado") and a line with the alarm's name.
 */
internal fun closingMessage(title: String, snooze: Boolean, finished: AlarmFinish?, clock: (Long) -> String): Pair<String, String> {
    val name = title.ifBlank { "Despertador" }
    val delayed = finished?.snoozed
    return when {
        !snooze -> "Desativado" to name
        delayed != null -> "Volta às ${clock(delayed.getLong("at"))}" to name
        else -> "Soneca não agendada" to "$name · pausado nesse horário ou alterado no Life"
    }
}

/** What happened to one alarm of the queue, for the list the user confirms; [group] is its alarm group in the app. */
internal data class TurnOutcome(val source: String, val title: String, val snoozed: Boolean, val at: Long, val group: String = "")

/** One alarm of the list the user confirms. [returnsAt]: when a snoozed one rings again; none if its pause ended it. */
internal data class SummaryRow(val source: String, val title: String, val group: String, val snoozed: Boolean, val returnsAt: Long?)

/**
 * The list shown after the whole queue snoozed at once, which waits for the user's OK: the snoozed alarms first, by return
 * time, then the dismissed ones. An alarm that rang again before the OK appears once, with its latest outcome. [returns] has
 * the time each snoozed alarm rings again, read only now: a later snooze or a change on the list moves them.
 */
internal fun summaryRows(outcomes: List<TurnOutcome>, returns: Map<String, Long>): List<SummaryRow> =
    outcomes.associateBy { it.source }.values.map {
        SummaryRow(it.source, it.title.ifBlank { "Despertador" }, it.group.trim(), it.snoozed, returns[it.source]?.takeIf { _ -> it.snoozed })
    }.sortedWith(compareBy({ !it.snoozed }, { it.returnsAt ?: Long.MAX_VALUE }, { it.title }))

/** The snoozed rows by alarm group, each group where its first alarm returns; those without a group come last. */
internal fun summaryGroups(rows: List<SummaryRow>): List<Pair<String, List<SummaryRow>>> =
    rows.filter { it.snoozed }.groupBy { it.group }.toList()
        .sortedWith(compareBy({ it.first.isEmpty() }, { (_, group) -> group.minOf { it.returnsAt ?: Long.MAX_VALUE } }))

internal fun eventStart(job: JSONObject) = job.optJSONObject("reminder")?.optLong("start", 0L) ?: 0L

/** Marks an alarm created from an event notification's button, until the app saves it in the agenda. */
internal const val QUICK = "quick"
/** The leads, in minutes before the event, offered as buttons on an event notification. */
internal val quickLeads = listOf(60, 30)
internal data class QuickChoice(val minutes: Int, val at: Long, val exists: Boolean)

internal class AlarmTurns(json: JSONObject = JSONObject()) {
    var jobs = objects(json.optJSONArray("jobs") ?: JSONArray())
        private set
    private var handled = objects(json.optJSONArray("handled") ?: JSONArray())
    private var signatures = json.optJSONObject("signatures") ?: JSONObject()
    private var pauses = json.optJSONObject("pauses") ?: JSONObject()
    private var replenishAt = json.optLong("replenishAt")
    private var dismissals = objects(json.optJSONArray("dismissals") ?: JSONArray())
    private var quickRequests = objects(json.optJSONArray("quickRequests") ?: JSONArray())

    val needsRenewal get() = jobs.isNotEmpty() || replenishAt != 0L
    val renewalTime get() = replenishAt

    fun encode() = JSONObject().put("jobs", JSONArray(jobs)).put("handled", JSONArray(handled))
        .put("signatures", signatures).put("pauses", pauses).put("replenishAt", replenishAt).put("dismissals", JSONArray(dismissals))
        .put("quickRequests", JSONArray(quickRequests))

    private fun sameOccurrence(first: JSONObject, second: JSONObject) =
        first.getString("id") == second.getString("id") && first.getLong("at") == second.getLong("at")

    fun replace(incoming: List<JSONObject>, newSignatures: JSONObject, newPauses: JSONObject, generatedAt: Long, renewAt: Long) {
        handled = handled.filter {
            it.getLong("handledAt") >= generatedAt - 7 * 24 * 60 * 60_000L ||
                (it.optBoolean("dispensed") && it.getLong("at") > generatedAt)
        }
        quickRequests = quickRequests.filter { it.getLong("at") > generatedAt - 60 * 60_000L }
        val pendingQuick = quickRequests.map { it.getString("key") }.toHashSet()
        val preserve = jobs.filter { job ->
            val source = job.getString("source")
            val signature = job.optString("signature", signatures.optString(source))
            val compatible = newSignatures.has(source) && (signature.isEmpty() || signature == newSignatures.optString(source))
            val at = job.getLong("at")
            job.has(RING_UNTIL) || compatible && !inPause(at, newPauses.optJSONObject(source)) &&
                (job.optBoolean(AWAITING) || job.optBoolean("snoozed") || at in (generatedAt - MAX_DELAY)..generatedAt) ||
                // An alarm from a notification button stays until the app saves it, and while it rings or snoozes.
                job.has(QUICK) && (job.optBoolean(AWAITING) || job.optBoolean("snoozed") || job.optString(QUICK) in pendingQuick)
        }
        // An edited alarm loses its postponed ring: the original time counts again if it is still in the plan.
        val undone = jobs.filter { job -> job.has(POSTPONED) && preserve.none { it === job } }
            .map { it.getString("source") to it.getLong(POSTPONED) }.toHashSet()
        handled = handled.filterNot { it.optBoolean("dispensed") && (it.optString("source") to it.getLong("at")) in undone }
        val completed = handled.map { it.getString("id") to it.getLong("at") }.toHashSet()
        jobs = (preserve + incoming.filterNot { (it.getString("id") to it.getLong("at")) in completed })
            .distinctBy { it.getString("id") to it.getLong("at") }
        signatures = newSignatures
        for (job in jobs) if (job.has(QUICK)) signatures.put(job.getString("source"), QUICK)
        pauses = newPauses
        replenishAt = renewAt
    }

    fun collect(mode: String, now: Long): Boolean {
        var changed = false
        val rang = mutableListOf<JSONObject>()
        jobs = jobs.filter { job ->
            if (job.getString("mode") != mode || job.optBoolean(AWAITING)) return@filter true
            val at = job.getLong("at")
            if (at > now) return@filter true
            changed = true
            if (at < now - MAX_DELAY) return@filter false
            val source = job.getString("source")
            job.put(AWAITING, true).put("signature", signatures.optString(source))
            rang += job
            true
        }
        // An alarm that rings brings the snoozes due within the app's default snooze, so near snoozes never drift apart.
        // A longer snooze or a postponed ring keeps its own time. Agenda notifications neither bring nor are brought.
        if (rang.isNotEmpty() && mode == ALARM) for (job in nearSnoozes(now, rang.maxOf { snoozeMinutes(it, GROUP_SNOOZE) })) {
            job.put(AWAITING, true).put("signature", job.optString("signature", signatures.optString(job.getString("source"))))
        }
        return changed
    }

    private fun pendingSnoozes() = jobs.filter {
        it.optString("mode") == ALARM && it.optBoolean("snoozed") && !it.has(POSTPONED) && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL)
    }

    /** The common snoozes that return within [minutes] from [now]. */
    private fun nearSnoozes(now: Long, minutes: Int) = pendingSnoozes().filter { it.getLong("at") <= now + minutes * 60_000L }

    fun waiting(mode: String) = jobs.filter { it.getString("mode") == mode && it.optBoolean(AWAITING) }
        .sortedBy { it.getLong("at") }

    // A restored screen may only attach to an existing turn. Looking it up
    // must never start a queued alarm, extend a deadline or consume a snooze.
    fun activeForScreen(commandKey: String, now: Long): JSONObject? = jobs.firstOrNull {
        it.optBoolean(AWAITING) && it.optString("mode") == "alarm" &&
            it.optLong(RING_UNTIL) > now && RingingAlarm(it).commandKey == commandKey
    }

    fun selectAlarm(now: Long): JSONObject? {
        // Alarms with their own tone wait for the standard ones, so their sound comes last.
        val waiting = waiting("alarm").sortedBy { customTone(it) }
        val next = waiting.firstOrNull { it.has(RING_UNTIL) } ?: waiting.firstOrNull() ?: return null
        if (!next.optBoolean(PRESENTED) && next.optLong(RING_UNTIL) <= now) {
            next.put(RING_UNTIL, now + RingingAlarm(next).ringMillis)
        }
        return next
    }

    /**
     * The volume key: the ringing alarm and every queued one with the standard sound (or silent) snooze together,
     * returning at the same time. Alarms with their own tone stay in the queue, unless [everyTone]: the gesture on the
     * screen is deliberate, so it snoozes them too.
     */
    fun snoozeAll(current: JSONObject, now: Long, everyTone: Boolean = false, chosen: Int? = null): List<AlarmFinish> {
        fun included(job: JSONObject) = everyTone || !customTone(job)
        if (!included(current)) return emptyList()
        val others = waiting("alarm").filter { !sameOccurrence(it, current) && included(it) }
        return listOfNotNull(finish(current, now, snooze = true, chosen)) + others.mapNotNull { finish(it, now, snooze = true, chosen) }
    }

    /** The event notification's buttons: an alarm 1 hour and 30 minutes before, if it exists or can still ring. */
    fun quickChoices(start: Long, now: Long): List<QuickChoice> = quickLeads.mapNotNull { minutes ->
        val at = start - minutes * 60_000L
        val exists = jobs.any { it.optString("mode") == ALARM && !it.optBoolean("snoozed") && it.getLong("at") == at }
        if (exists || at > now + 60_000L) QuickChoice(minutes, at, exists) else null
    }

    /**
     * Creates the alarm an event notification's button asked for. It rings natively until the app saves it in the
     * agenda and acknowledges it; [template] carries the user's default alarm settings.
     */
    fun addQuick(event: String, start: Long, minutes: Int, template: JSONObject, now: Long): JSONObject? {
        val choice = quickChoices(start, now).firstOrNull { it.minutes == minutes } ?: return null
        if (choice.exists) return null
        // The time of the tap sets this request apart from an earlier one whose alarm was turned off or edited in the app.
        val key = "$event:$start:$minutes:$now"
        val source = "$QUICK:$key"
        val job = JSONObject(template.toString()).put("id", source).put("source", source).put("at", choice.at)
            .put("mode", ALARM).put(QUICK, key)
        job.remove("title")
        job.remove("toneUri")
        signatures.put(source, QUICK)
        jobs = jobs + job
        quickRequests = quickRequests + JSONObject().put("key", key).put("event", event).put("start", start)
            .put("minutes", minutes).put("at", choice.at)
        return job
    }

    fun quickRequests() = quickRequests.toList()

    /** The app saved these alarms in the agenda: its own plan rings them from now on. */
    fun acknowledgeQuick(keys: Set<String>): Boolean {
        if (keys.isEmpty() || quickRequests.none { it.getString("key") in keys }) return false
        quickRequests = quickRequests.filterNot { it.getString("key") in keys }
        jobs = jobs.filterNot {
            it.optString(QUICK) in keys && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) && !it.optBoolean("snoozed")
        }
        return true
    }

    /**
     * "+30 min" on a snooze's notification: the snoozes that return together at [at] return later, still together; without
     * [at], every waiting snooze. One that lands in its alarm's pause ends.
     */
    fun extendSnoozes(minutes: Int, now: Long, at: Long? = null): Boolean {
        val group = pendingSnoozes().filter { it.getLong("at") > now && (at == null || it.getLong("at") == at) }
        for (job in group) job.put("at", job.getLong("at") + minutes * 60_000L)
        jobs = jobs.filterNot { job -> group.any { it === job } && inPause(job.getLong("at"), pauses.optJSONObject(job.getString("source"))) }
        return group.isNotEmpty()
    }

    /**
     * Postpones one upcoming alarm, counted from its own time, and resolves to the new time. The repetition stays as it
     * is: only this occurrence moves. A snooze takes the other snoozes with it, as they always return together.
     * One already postponed also takes negative [minutes], to ring earlier but still after its own time.
     * Nothing changes when the alarm is no longer waiting or the new time falls in its pause.
     */
    fun postpone(source: String, at: Long, minutes: Int, now: Long): Long? {
        val job = jobs.firstOrNull {
            it.optString("mode") == ALARM && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
                it.getString("source") == source && it.getLong("at") == at
        } ?: return null
        val later = at + minutes * 60_000L
        if (minutes == 0 || minutes < 0 && later <= job.optLong(POSTPONED, Long.MAX_VALUE) || later <= now || inPause(later, pauses.optJSONObject(source))) return null
        if (job.optBoolean("snoozed")) {
            if (job.has(POSTPONED)) job.put("at", later) else extendSnoozes(minutes, now, at)
            return later
        }
        // The app's next plan still has this occurrence: its identity stays recorded, as when it is dismissed.
        handled = handled + handledEntry(job, now).put("dispensed", true).put("source", source)
        jobs = jobs.filterNot { it === job } + JSONObject(job.toString()).put("id", "${job.getString("id")}:snooze:$now")
            .put("at", later).put("snoozed", true).put(POSTPONED, at).put("signature", signatures.optString(source))
        return later
    }

    /**
     * The list after the whole queue snoozed: these alarms snooze again, counted from [now], for [minutes] or each one's own
     * snooze. One that lands in its alarm's pause ends.
     */
    fun resnooze(sources: Set<String>, minutes: Int?, now: Long): Boolean {
        val moved = snoozes(now).filter { it.getString("source") in sources }
        for (job in moved) job.put("at", now + (minutes ?: snoozeMinutes(job)) * 60_000L)
        jobs = jobs.filterNot { job -> moved.any { it === job } && inPause(job.getLong("at"), pauses.optJSONObject(job.getString("source"))) }
        return moved.isNotEmpty()
    }

    fun presented(job: JSONObject): Boolean {
        val active = jobs.firstOrNull { it.has(RING_UNTIL) && sameOccurrence(it, job) } ?: return false
        active.put(PRESENTED, true)
        return true
    }

    fun finishReminders(delivered: List<JSONObject>, now: Long): Boolean {
        val keys = delivered.map { it.getString("id") to it.getLong("at") }.toHashSet()
        val completed = jobs.filter { job ->
            job.getString("mode") == REMINDER && job.optBoolean(AWAITING) &&
                (job.getString("id") to job.getLong("at")) in keys
        }.toHashSet()
        if (completed.isEmpty()) return false
        jobs = jobs.filterNot(completed::contains)
        handled = handled + completed.map { job ->
            JSONObject().put("id", job.getString("id")).put("at", job.getLong("at")).put("handledAt", now)
        }
        return true
    }

    /** Snoozes waiting to ring again; a snooze that is ringing now belongs to the ring screen. */
    fun snoozes(now: Long) = jobs.filter {
        it.optBoolean("snoozed") && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) && it.getLong("at") >= now - MAX_DELAY
    }.sortedBy { it.getLong("at") }

    /** The alarms that ring in the next 2 hours, in order; a snoozed or postponed one is in [snoozes]. */
    fun upcoming(now: Long) = jobs.filter {
        it.optString("mode") == ALARM && !it.optBoolean("snoozed") && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
            it.getLong("at") > now && it.getLong("at") <= now + UPCOMING_WINDOW
    }.sortedBy { it.getLong("at") }

    /**
     * The upcoming alarms to show again after Android dropped the notifications, as their delivery shows them: those whose
     * notice was delivered, even if further than 2 hours, with every alarm of the next 2 hours. With no notice delivered
     * the group did not exist.
     */
    fun noticedUpcoming(now: Long): List<JSONObject> {
        val delivered = handled.map { it.optString("id") }.toHashSet()
        val noticed = jobs.filter {
            it.optString("mode") == ALARM && !it.optBoolean("snoozed") && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
                it.getLong("at") > now && "${it.getString("id")}:notice" in delivered
        }
        return if (noticed.isEmpty()) emptyList() else (noticed + upcoming(now)).distinct().sortedBy { it.getLong("at") }
    }

    /**
     * The events already notified that did not start yet, or, for a whole day, did not end: the latest reminder of each
     * one, in order. An event removed, completed or moved since then is left out.
     */
    fun noticedEvents(delivered: List<JSONObject>, now: Long): List<JSONObject> = delivered.filter { job ->
        val reminder = job.optJSONObject("reminder") ?: return@filter false
        val source = job.getString("source")
        reminder.optLong(if (reminder.has("allDay")) "end" else "start") > now &&
            signatures.has(source) && job.optString("signature") == signatures.optString(source)
    }.associateBy { it.getString("source") to eventStart(it) }.values.sortedBy(::eventStart)

    /**
     * Stops the snoozes of one alarm. A postponed ring goes back to its own time when that is still ahead: the app's plan
     * does not change, so it would not bring the occurrence back by itself.
     */
    fun cancelSnooze(source: String, now: Long): Boolean {
        val cancelled = snoozes(now).filter { it.getString("source") == source }
        if (cancelled.isEmpty()) return false
        val restored = cancelled.filter { it.has(POSTPONED) && it.getLong(POSTPONED) > now }.map { job ->
            JSONObject(job.toString()).put("id", job.getString("id").substringBefore(":snooze:")).put("at", job.getLong(POSTPONED))
                .apply { remove("snoozed"); remove(POSTPONED); remove("signature") }
        }
        val back = restored.map { it.getString("id") to it.getLong("at") }.toHashSet()
        handled = handled.filterNot { it.optBoolean("dispensed") && (it.getString("id") to it.getLong("at")) in back }
        jobs = jobs.filterNot { job -> cancelled.any { it === job } } + restored
        return true
    }

    fun pendingAlarm(id: String, at: Long, snoozed: Boolean): JSONObject? = jobs.firstOrNull {
        it.optString("mode") == ALARM && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
            it.optString("id") == id && it.optLong("at") == at && it.optBoolean("snoozed") == snoozed
    }

    fun dismissPending(id: String, at: Long, snoozed: Boolean, now: Long): Boolean {
        val job = pendingAlarm(id, at, snoozed) ?: return false
        jobs = jobs.filterNot { it === job }
        if (job.optString("mode") == ALARM) recordDismissal(job, if (snoozed && !job.has(POSTPONED)) "snooze" else "upcoming", now)
        if (!snoozed) {
            // A schedule refresh may still contain this occurrence. Remember its
            // exact identity without changing the repeating alarm or its settings.
            handled = handled + handledEntry(job, now).put("dispensed", true).put("source", job.getString("source"))
        }
        return true
    }

    /**
     * "Dispensar" and "Desativar" in the app, which turn the upcoming alarm, the postponed one or the snooze off as the
     * notification does. The app's own plan already leaves out an upcoming occurrence it dismissed.
     */
    fun dismissWaiting(source: String, at: Long, now: Long): Boolean {
        val found = jobs.filter {
            it.optString("mode") == ALARM && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
                it.getString("source") == source && it.getLong("at") == at
        }
        val job = found.firstOrNull() ?: return false
        jobs = jobs.filterNot { other -> found.any { it === other } }
        recordDismissal(job, if (job.optBoolean("snoozed") && !job.has(POSTPONED)) "snooze" else "upcoming", now)
        return true
    }

    /**
     * Records a dismissed alarm: how ("ring" on the ringing screen, "upcoming" before it rang,
     * "snooze" while snoozed), its time and the moment. Each new one clears those older than 12 hours.
     */
    private fun recordDismissal(job: JSONObject, how: String, now: Long) {
        // A snooze pulled forward by another alarm rang before its own time: record when it really rang.
        val rang = if (how == "ring" && job.has(RING_UNTIL)) job.getLong(RING_UNTIL) - RingingAlarm(job).ringMillis else job.getLong("at")
        val entry = JSONObject().put("source", job.getString("source")).put("at", minOf(rang, job.getLong("at")))
            .put("dismissedAt", now).put("how", how)
        dismissals = dismissals.filter { it.optLong("dismissedAt") >= now - DISMISSAL_KEEP } + entry
    }

    /** Recently dismissed alarms, newest first. */
    fun dismissals() = dismissals.sortedByDescending { it.optLong("dismissedAt") }

    fun dispensed(now: Long) = handled.filter { it.optBoolean("dispensed") && it.getLong("at") > now }

    fun restoreDispensed(source: String, now: Long): Boolean {
        val restored = dispensed(now).filter { it.optString("source") == source }
        if (restored.isEmpty()) return false
        handled = handled.filterNot { it in restored }
        return true
    }

    private fun handledEntry(job: JSONObject, now: Long) =
        JSONObject().put("id", job.getString("id")).put("at", job.getLong("at")).put("handledAt", now)

    /** [chosen]: a snooze length the user picked on the screen or the notification, for the whole group. */
    fun finish(job: JSONObject, now: Long, snooze: Boolean, chosen: Int? = null): AlarmFinish? {
        val current = jobs.firstOrNull { it.optBoolean(AWAITING) && sameOccurrence(it, job) } ?: return null
        jobs = jobs.filterNot { it === current }
        handled = handled + handledEntry(current, now)
        if (!snooze) recordDismissal(current, "ring", now)
        if (snooze) {
            val alarm = RingingAlarm(current)
            val source = current.getString("source")
            val signature = current.optString("signature")
            val valid = signatures.has(source) && (signature.isEmpty() || signatures.optString(source) == signature)
            if (!valid) return AlarmFinish(null, job = current)
            // The near snoozes return together, the snooze counted from this latest snooze; a longer one keeps its time.
            // One shared snooze length keeps it; mixed lengths use the app's default.
            val group = nearSnoozes(now, snoozeMinutes(current, GROUP_SNOOZE))
            val lengths = (group + current).map { snoozeMinutes(it) }.toSet()
            val minutes = chosen ?: lengths.singleOrNull() ?: snoozeMinutes(current, GROUP_SNOOZE)
            val at = now + minutes * 60_000L
            for (other in group) other.put("at", at)
            jobs = jobs.filterNot { other -> group.any { it === other } && inPause(at, pauses.optJSONObject(other.getString("source"))) }
            if (!inPause(at, pauses.optJSONObject(source))) {
                val delayed = JSONObject(current.toString()).apply {
                    remove(AWAITING)
                    remove(RING_UNTIL)
                    remove(PRESENTED)
                    // From here on it is a common snooze.
                    remove(POSTPONED)
                    put("id", "${alarm.id.substringBefore(":snooze:")}:snooze:$now")
                    put("at", at)
                    put("snoozed", true)
                }
                jobs = jobs + delayed
                return AlarmFinish(delayed, current)
            }
        }
        return AlarmFinish(null, job = current)
    }
}
