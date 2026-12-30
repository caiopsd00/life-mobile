package expo.modules.lifealarm

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** The longest ring and the longest snooze, in minutes: just under a day. */
private const val MAX_MINUTES = 24 * 60 - 1

/** An alarm whose turn came. [commandKey] tells this turn apart, so an old button cannot act on the next one. */
internal class RingingAlarm(val job: JSONObject) {
    val id: String = job.getString("id")
    val at: Long = job.getLong("at")
    val title: String = job.optString("title", "Despertador")
    val commandKey = "$id:$at"
    /** When it was due, if it could not ring in its time. */
    val missedAt: Long? = job.optLong(MISSED).takeIf { it > 0L }
    val ringMillis: Long = job.optInt("ringMinutes", 5).coerceIn(1, MAX_MINUTES) * 60_000L
}

internal fun snoozeMinutes(job: JSONObject, key: String = "snooze") = job.optInt(key, 10).coerceIn(1, MAX_MINUTES)

/** When a snoozed alarm that returns at [at] rings after [minutes] more; one already due counts from [now]. */
internal fun laterReturn(at: Long, minutes: Int, now: Long) = maxOf(at, now) + minutes * 60_000L

internal const val MAX_DELAY = 30 * 60_000L
/** From this delay on, the ring says when it was due. */
private const val MISSED_AFTER = 60_000L
/** A bigger change than this in the phone's clock was made by hand or by the network, and is not the clock's own drift. */
private const val CLOCK_MOVED = 60_000L
/** How soon what is due and did not go out is tried again. */
private const val RETRY = 15_000L
internal const val AWAITING = "awaiting"
internal const val RING_UNTIL = "ringUntil"
internal const val PRESENTED = "presented"
/** In the queue ([AWAITING]) without being called: "Não perturbe" keeps it, and lets it go when it ends. */
internal const val KEPT = "kept"
/** The notification of one kept already came out: swiped away, it stays away. */
internal const val KEPT_SHOWN = "keptShown"
/** The time a ring was due, when it only rings long after it, as with the phone off, until the user handles it. */
internal const val MISSED = "missedAt"
/** The app's default snooze, used when the alarms snoozed together have different snoozes. */
internal const val GROUP_SNOOZE = "groupSnooze"
/**
 * The original time of an alarm the user moved to another one, earlier or later. It waits like a snooze, but on its
 * own: another alarm that rings neither brings it along nor changes its time.
 */
internal const val POSTPONED = "postponedFrom"
/** Marks a ring the user asked for once more today, after the alarm's own time, until it is turned off. */
internal const val AGAIN = "again"
/** The zone that gave a clock alarm its time: only the app reads it, to know the ring after a trip. */
internal const val ZONE = "zone"
/** The original time of a common snooze, for the order among those that return together. */
private const val ORIGINAL = "originalAt"
/**
 * When the ones that snoozed at once, as the whole queue, return: at that time, they are in the notice of the queue. One
 * that ends or goes to another time leaves it, and is there again if "Desfazer" brings it back.
 */
private const val TOGETHER = "togetherAt"
/** The agenda of the commitment the alarm is of; a standalone one has none. */
internal const val AGENDA = "agenda"
/** Minutes before the ring from which an alarm is in the notifications; absent when its notice is off. */
private const val NOTICE_LEAD = "noticeLead"
/** What the user sets in an alarm, the same in all its rings. */
private val settings = listOf("sound", "vibrate", "ringMinutes", "rampSeconds", "snooze", GROUP_SNOOZE, NOTICE_LEAD, AGENDA)
/** The ring kept in the record of a dismissal made in the app. */
private const val UNDO = "ring"
/** The app's word on a ring whose commitment was finished, and how its dismissal is recorded. */
private const val FINISHED = "finished"
/** The ring's own time in the record of a dismissal, by which the app finds the alarm it is of now. */
internal const val OWN_TIME = "original"

/** How long a dismissed alarm stays in the recent list; older ones go when another is dismissed. */
internal const val DISMISSAL_KEEP = 12 * 60 * 60_000L

internal fun objects(array: JSONArray) = (0 until array.length()).mapNotNull(array::optJSONObject)
internal fun inPause(at: Long, pause: JSONObject?) = pause != null &&
    at >= pause.optLong("startAt", Long.MIN_VALUE) && at < pause.optLong("endBefore", Long.MAX_VALUE)

/** [job]: the alarm that was handled; [snoozed]: its next turn, when it returns. */
internal data class AlarmFinish(val snoozed: JSONObject?, val job: JSONObject? = null)

/** The notice of the queue that snoozed: its alarms, which return at [at]. [back]: it had left with the last of them. [changed]: to be saved. */
internal data class QueueNotice(val at: Long, val rings: List<JSONObject>, val back: Boolean, val changed: Boolean)

/**
 * An alarm with a tone other than the standard one. It rings last in its queue, always with its own sound,
 * and only an action on the screen handles it: the volume keys do nothing.
 */
// The tone's address stays in the presentation storage; the sound choice alone marks it.
internal fun customTone(job: JSONObject) = job.optString("sound") == "custom"

/** Marks the alarm the Air Domo panel asked for, with its kind: something to approve, a payment or the list of prices. */
internal const val DOMO = "domo"
internal const val DOMO_APPROVE = "aprovar"
internal const val DOMO_PAYMENT = "pagamento"
/** The list of prices of the week: its alarm is always one, and the panel itself knows until when he put it off. */
internal const val DOMO_LIST = "lista"
internal val domoKinds = listOf(DOMO_APPROVE, DOMO_PAYMENT, DOMO_LIST)
/** The Air Domo alarm rings for this long and returns by itself after this snooze: only the panel ends it. */
private const val DOMO_RING = 2
internal const val DOMO_SNOOZE = 5
internal fun domoAlarm(job: JSONObject) = job.has(DOMO)
internal fun domoList(job: JSONObject) = job.optString(DOMO) == DOMO_LIST
/** A guest's message or payment: only the phone knows when he put it off to. */
internal fun domoCase(job: JSONObject) = domoAlarm(job) && !domoList(job)
/** What waits on the panel that this alarm speaks for, by [caseKey]: with one put off, what comes later rings in another alarm. */
private const val CASES = "cases"
/** He put this one off to a time of his own: until then, nothing brings it back but that time. */
internal const val PUT_OFF = "putOff"
/** For how long, in minutes, a guest's alarm can stay quiet. */
internal const val LONGEST_CASE = 2 * 24 * 60
/** The panel's name of a case may have the guest's phone, and the queue is read before the first unlock. */
internal fun caseKey(id: String) = UUID.nameUUIDFromBytes(id.toByteArray()).toString()
internal fun casesOf(job: JSONObject): Set<String> = job.optJSONArray(CASES)?.let { list -> (0 until list.length()).map(list::getString).toSet() }.orEmpty()
internal fun domoSource(kind: String) = "$DOMO:$kind"

/** An alarm the volume keys neither snooze nor silence, and that never rings only by vibration: it needs an action on the screen. */
internal fun needsAction(job: JSONObject) = customTone(job) || domoAlarm(job)

/** Whether this ring only vibrates: [quietQueue] is on from the user's action on one alarm until the queue empties. */
internal fun onlyVibrates(job: JSONObject, quietQueue: Boolean) = quietQueue && !needsAction(job)

internal fun eventStart(job: JSONObject) = job.optJSONObject("reminder")?.optLong("start", 0L) ?: job.optLong(EVENT_AT)
/** The same start in the plan, which has no text of the event: a late reminder still matters until then. */
internal const val EVENT_AT = "eventAt"
/** In the plan too, the end of an event of whole days: its late reminder matters until then. */
internal const val EVENT_UNTIL = "eventUntil"
/** Marks a reminder that already went out before the first unlock, without its texts: it stays to be completed in silence. */
internal const val UNTITLED = "untitled"

/** One notification for each occurrence of an event: its later reminder takes the place of the earlier one. */
internal fun eventTag(job: JSONObject) = "$EVENT_TAG${job.getString("source")}:${eventStart(job)}"
private const val EVENT_TAG = "life-event:"

/** An event notification on screen: the event and when its occurrence starts. */
internal data class EventNotice(val tag: String, val source: String, val start: Long)

/** The event of a notification, or null for the other notifications and for an event without a known start. */
internal fun eventNotice(tag: String?): EventNotice? {
    if (tag == null || !tag.startsWith(EVENT_TAG)) return null
    val start = tag.substringAfterLast(':').toLongOrNull()?.takeIf { it > 0L } ?: return null
    return EventNotice(tag, tag.removePrefix(EVENT_TAG).substringBeforeLast(':'), start)
}

/** Marks an alarm created from an event notification's button, until the app saves it in the agenda. */
internal const val QUICK = "quick"
/** The leads, in minutes before the event, offered as buttons on an event notification. */
internal val quickLeads = listOf(60, 30)
/** [silent]: it exists and "Não perturbe" keeps it from ringing. */
internal data class QuickChoice(val minutes: Int, val at: Long, val exists: Boolean, val silent: Boolean = false)

/** The occurrence an event notification speaks of: its id without the notification's ending, as the app plans both. */
internal fun occurrenceOf(notice: JSONObject) = notice.optString("id").replace(Regex("(:notification)?:-?\\d+$"), "")

/** An alarm waiting for its time: not ringing nor in the queue. A snooze or a postponed ring waits too. */
private fun idleAlarm(job: JSONObject) = job.optString("mode") == ALARM && !job.optBoolean(AWAITING) && !job.has(RING_UNTIL)

/** Too long after its time to go out as if nothing had happened, as with the phone off or its channel closed. */
private fun late(job: JSONObject, now: Long) = job.getLong("at") < now - MAX_DELAY

/** What waits for the first unlock, when the user's texts open: a late reminder, or one that went out without them. */
private fun needsTexts(job: JSONObject, now: Long) = job.optString("mode") == REMINDER && (late(job, now) || job.optBoolean(UNTITLED))

/** The alarm's own time, before it snoozed or was postponed. */
internal fun originalTime(job: JSONObject): Long = job.optLong(POSTPONED, job.optLong(ORIGINAL, job.getLong("at")))

/** Names a ring of [AlarmTurns.held] for the app: its alarm and its own time. */
internal fun heldKey(job: JSONObject) = "${job.getString("source")}@${originalTime(job)}"

/** By the time of the ring; those that ring together, by their original times. */
private val byRing = compareBy<JSONObject>({ it.getLong("at") }, ::originalTime)

/** The rules of the queue, without Android: what waits, what rings, what snoozes and what was turned off. */
internal class AlarmTurns(json: JSONObject = JSONObject()) {
    var jobs = objects(json.optJSONArray("jobs") ?: JSONArray())
        private set
    private var handled = objects(json.optJSONArray("handled") ?: JSONArray())
    private var signatures = json.optJSONObject("signatures") ?: JSONObject()
    private var pauses = json.optJSONObject("pauses") ?: JSONObject()
    private var replenishAt = json.optLong("replenishAt")
    private var dismissals = objects(json.optJSONArray("dismissals") ?: JSONArray())
    private var quickRequests = objects(json.optJSONArray("quickRequests") ?: JSONArray())
    /** The notification group each waiting alarm already entered. */
    private var grouped = json.optJSONObject("grouped") ?: JSONObject()
    /** Since when Android has the alarms of this queue armed, without a break and on a clock nobody moved; 0 while it refuses them. */
    private var armedSince = json.optLong("armedSince")
    /** The phone's clock when the queue was last used (see [followClock]). */
    private var clock = json.optJSONObject("clock")
    /** When the alarms of the notice of the queue return, as it was last shown. */
    private var queueNotice = json.optLong("queueNotice")
    /** That notice left the screen because no alarm of it was left, and not by the user's hand. */
    private var queueEmptied = json.optBoolean("queueEmptied")
    /** "Não perturbe", while it is on. */
    var quiet = json.optJSONObject("quiet")?.let(Quiet::of)
        private set

    val needsRenewal get() = jobs.isNotEmpty() || replenishAt != 0L
    val renewalTime get() = replenishAt

    fun encode() = JSONObject().put("jobs", JSONArray(jobs)).put("handled", JSONArray(handled))
        .put("signatures", signatures).put("pauses", pauses).put("replenishAt", replenishAt).put("dismissals", JSONArray(dismissals))
        .put("quickRequests", JSONArray(quickRequests)).put("grouped", grouped)
        .put("armedSince", armedSince).put("clock", clock).put("queueNotice", queueNotice).put("queueEmptied", queueEmptied)
        .put("quiet", quiet?.encode())

    /**
     * A late alert no longer goes out, except the reminder of an event that still matters or that is on screen without its texts,
     * and the alarm that was armed and could not ring, as with the phone off: it still rings, however late. The panel's alarm
     * does not: the panel says again what waits.
     */
    private fun lost(job: JSONObject, now: Long) = late(job, now) &&
        if (job.optString("mode") == ALARM) domoAlarm(job) || armedSince == 0L || job.getLong("at") < armedSince
        else job.optLong(EVENT_UNTIL, job.optLong(EVENT_AT)) <= now && !job.optBoolean(UNTITLED)

    /** A snooze or a moved ring that no longer rings, so it holds nothing back. */
    private fun lostSnooze(job: JSONObject, now: Long) = idleAlarm(job) && job.optBoolean("snoozed") && !domoAlarm(job) && lost(job, now)

    /** Whether Android accepts the alarms of this queue now. What was due while it did not was never armed. Tells if that changed. */
    fun armed(accepted: Boolean, now: Long): Boolean {
        if (accepted == (armedSince != 0L)) return false
        armedSince = if (accepted) now else 0L
        return true
    }

    /**
     * Only time that went by can miss a ring, not a clock moved over it: within one [start] of the phone, the clock and the time
     * since that start ([sinceStart]) go together. A phone that starts with its clock behind, as after the battery died, has it
     * corrected later: that one did miss them. Nothing was missed by another [installation], which only received this queue.
     * "Não perturbe" lasts the time he asked for: its end goes along with a clock moved by hand, and not with one that only got right.
     * Tells if what was due until now no longer counts as missed, or if that end changed: kept only in memory, a restart would undo it.
     */
    fun followClock(installation: Long, start: Int, sinceStart: Long, now: Long): Boolean {
        val before = clock
        val began = now - sinceStart
        var behind = false
        var forgets = false
        var quietMoved = false
        if (before != null && (armedSince != 0L || quiet != null)) {
            // The time since the start never goes back within it, even if Android did not count the new start yet.
            val sameStart = before.optInt("start") == start && sinceStart >= before.optLong("seen") - before.optLong("began")
            val moved = sameStart && Math.abs(began - before.optLong("began")) >= CLOCK_MOVED
            behind = if (sameStart) before.optBoolean("behind") && !moved else now < before.optLong("seen")
            val another = before.optLong("installation") != installation
            val byHand = moved && !before.optBoolean("behind")
            forgets = armedSince != 0L && (another || byHand)
            if (forgets) armedSince = now
            quiet?.let { on ->
                if (another) {
                    quiet = null
                    jobs = jobs.filterNot { it.optBoolean(KEPT) }
                } else if (byHand && on.until != 0L) quiet = on.copy(until = on.until + began - before.optLong("began"))
                quietMoved = quiet != on
            }
        }
        clock = JSONObject().put("installation", installation).put("start", start).put("began", began).put("seen", now).put("behind", behind)
        return forgets || quietMoved
    }

    private fun sameOccurrence(first: JSONObject, second: JSONObject) =
        first.getString("id") == second.getString("id") && first.getLong("at") == second.getLong("at")

    /** The rings that no longer depend on the plan: they wait for another time or in the queue, ring now, or are late. */
    fun held(now: Long) = jobs.filter {
        it.optString("mode") == ALARM && !domoAlarm(it) && (!idleAlarm(it) || it.optBoolean("snoozed") || it.getLong("at") <= now)
    }

    /**
     * Changes with what the app tells the server of the rings apart from the plan, of the dismissed ones and of "Não perturbe". Not with
     * time alone: the server knows the times, and Android would wake the app for nothing.
     */
    fun heldMark(): String {
        val rings = jobs.filter { it.optString("mode") == ALARM && !domoAlarm(it) && (!idleAlarm(it) || it.optBoolean("snoozed")) }
            .map { "${heldKey(it)} ${it.getLong("at")} ${it.has(POSTPONED)} ${it.optBoolean(AGAIN)}" }
        val away = handled.filter { it.optBoolean("dispensed") }.map { "${it.optString("source")} ${it.getLong("at")}" }
        val off = dismissals.map { "${it.getString("source")} ${it.getLong("at")} ${it.getLong("dismissedAt")}" }
        val silence = quiet?.let { on -> listOf(kept().map(::heldKey) + on.toString()) }.orEmpty()
        return UUID.nameUUIDFromBytes((listOf(rings, away, off) + silence).joinToString("|") { it.sorted().joinToString("\n") }.toByteArray()).toString()
    }

    /**
     * The app's new plan. [verdicts] says, for each ring of [held], by [heldKey], whether its alarm still has it: skipping,
     * completing or editing another day changes the alarm's signature, but not the ring that waits. A ring it does not speak
     * of follows the signature, or, if it began to ring meanwhile, goes on as it is. An alarm in place of the verdict is the
     * same ring, now of an occurrence apart from its series: what waits or was dismissed becomes of that alarm. [FINISHED] ends
     * the ring also while it plays; "Desfazer" still brings it back.
     */
    fun replace(
        incoming: List<JSONObject>, newSignatures: JSONObject, newPauses: JSONObject, generatedAt: Long, renewAt: Long, verdicts: JSONObject = JSONObject(),
    ) {
        fun finished(job: JSONObject) = verdicts.opt(heldKey(job)) == FINISHED
        val apart = verdicts.keys().asSequence().toList().mapNotNull { key -> verdicts.optJSONObject(key)?.let { key to it } }.toMap()
        // One in the queue or ringing keeps its name until it snoozes: the buttons on the screen speak of it. One that "Não perturbe"
        // keeps is on no screen, and may wait there for days: its notification goes out again by the new name.
        for (job in jobs) if (job.optBoolean(KEPT) || idleAlarm(job) && job.optBoolean("snoozed")) apart[heldKey(job)]?.let { ring ->
            val source = ring.getString("source")
            if (source != job.getString("source")) job.remove(KEPT_SHOWN)
            val turn = job.getString("id").substringAfter(":snooze:", "")
            job.put("id", ring.getString("id") + if (turn.isEmpty()) "" else ":snooze:$turn").put("source", source)
                .put("signature", newSignatures.optString(source))
        }
        for (entry in handled) if (entry.optBoolean("dispensed")) apart["${entry.optString("source")}@${entry.getLong("at")}"]?.let { ring ->
            entry.put("id", ring.getString("id")).put("source", ring.getString("source"))
        }
        // "Desativados" names it after the alarm it is of now. What "Desfazer" brings back follows with the next plan.
        for (entry in dismissals) apart["${entry.getString("source")}@${entry.optLong(OWN_TIME)}"]?.let { entry.put("source", it.getString("source")) }
        fun stays(job: JSONObject): Boolean {
            val source = job.getString("source")
            val signature = job.optString("signature", signatures.optString(source))
            return newSignatures.has(source) && !finished(job) && (verdicts.opt(heldKey(job)) as? Boolean
                ?: (heldKey(job) in apart || job.has(RING_UNTIL) || signature.isEmpty() || signature == newSignatures.optString(source)))
        }
        handled = handled.filter {
            it.getLong("handledAt") >= generatedAt - 7 * 24 * 60 * 60_000L ||
                (it.optBoolean("dispensed") && it.getLong("at") > generatedAt)
        }
        jobs = jobs.filterNot { lostSnooze(it, generatedAt) }
        quickRequests = quickRequests.filter { (quickTime(it) ?: it.getLong("at")) > generatedAt - 60 * 60_000L }
        val pendingQuick = quickRequests.map { it.getString("key") }.toHashSet()
        val preserve = jobs.filter { job ->
            val at = job.getLong("at")
            job.has(RING_UNTIL) && !finished(job) || stays(job) && !inPause(at, newPauses.optJSONObject(job.getString("source"))) &&
                (job.optBoolean(AWAITING) || job.optBoolean("snoozed") || job.optBoolean(UNTITLED) || at <= generatedAt && !lost(job, generatedAt)) ||
                // The app does not know the panel's alarms: only the panel, or the user, ends them.
                domoAlarm(job) ||
                // An alarm from a notification button stays until the app saves it, and while it rings or snoozes.
                job.has(QUICK) && (job.optBoolean(AWAITING) || job.optBoolean("snoozed") || job.optString(QUICK) in pendingQuick)
        }
        // One whose own time is still ahead comes back with the plan if the commitment is opened again.
        for (job in jobs) if (finished(job) && originalTime(job) <= generatedAt) recordDismissal(job, FINISHED, generatedAt, undoable = true)
        // Its next snooze is judged by the alarm of now, not by the one from before the change that did not touch this ring.
        for (job in preserve) if (stays(job)) job.put("signature", newSignatures.optString(job.getString("source")))
        // What does not ring yet rings as its alarm is now, not as it was when it snoozed or was postponed.
        val alarms = (apart.values + incoming).filter { it.optString("mode") == ALARM }.associateBy { it.getString("source") }
        for (job in preserve) if (job.optString("mode") == ALARM && !job.has(RING_UNTIL)) alarms[job.getString("source")]?.let { alarm ->
            for (setting in settings) if (alarm.has(setting)) job.put(setting, alarm.get(setting)) else job.remove(setting)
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
        for (job in jobs) if (domoAlarm(job)) signatures.put(job.getString("source"), DOMO)
        pauses = newPauses
        replenishAt = renewAt
        // Together with the plan that already brings them: if the app ended before confirming, each would ring as two.
        acknowledgeQuick(quickRequests.map { it.getString("key") }.filter { newSignatures.has("$QUICK-$it") }.toHashSet())
    }

    /**
     * Puts what is due in the queue. Without the service [ringing], a turn that ended long ago is of a queue left in the
     * middle, as when the phone went off: it starts over, except what is lost. The panel's alarm stays, as only the panel ends
     * it. Until the phone is [unlocked] once there is no text of the user, so a late reminder waits for its title, and one that
     * went out without it too.
     */
    fun collect(mode: String, now: Long, ringing: Boolean = true, unlocked: Boolean = true): Boolean {
        var changed = mode == ALARM && followQuiet(now)
        val rang = mutableListOf<JSONObject>()
        val abandoned = mode == ALARM && !ringing && jobs.any { it.optLong(RING_UNTIL, now) < now - MAX_DELAY }
        jobs = jobs.filter { job ->
            if (job.getString("mode") != mode) return@filter true
            if (job.optBoolean(AWAITING)) {
                // What "Não perturbe" keeps is not of the queue that was left in the middle.
                if (!abandoned || domoAlarm(job) || job.optBoolean(KEPT)) return@filter true
                changed = true
                // One that already came late, as when "Não perturbe" let it go, was not lost for that.
                if (lost(job, now) && !job.has(MISSED)) return@filter false
                job.remove(RING_UNTIL)
                job.remove(PRESENTED)
                if (late(job, now)) job.put(MISSED, job.getLong("at"))
                return@filter true
            }
            if (job.getLong("at") > now) return@filter true
            val lost = lost(job, now)
            if (!lost && !unlocked && needsTexts(job, now)) return@filter true
            changed = true
            if (lost) return@filter false
            job.put(AWAITING, true).put("signature", signatures.optString(job.getString("source")))
            job.remove(PUT_OFF)
            if (mode == ALARM) tellMissed(job, now)
            rang += job
            true
        }
        joinCases()
        // An alarm that rings brings the snoozes due within the app's default snooze, so near snoozes never drift apart.
        // A longer snooze or a postponed ring keeps its own time. Agenda notifications and the panel's alarms neither bring nor are brought.
        val bringing = rang.filterNot(::domoAlarm)
        if (bringing.isNotEmpty() && mode == ALARM) for (job in nearSnoozes(now, bringing.maxOf { snoozeMinutes(it, GROUP_SNOOZE) }).filterNot(::domoAlarm)) {
            job.put(AWAITING, true).put("signature", job.optString("signature", signatures.optString(job.getString("source"))))
        }
        return changed
    }

    private fun pendingSnoozes() = jobs.filter {
        idleAlarm(it) && it.optBoolean("snoozed") && !it.has(POSTPONED)
    }

    /** The common snoozes that return within [minutes] from [now]. One that "Não perturbe" is for keeps its time, also after its end. */
    private fun nearSnoozes(now: Long, minutes: Int) =
        pendingSnoozes().filter { it.getLong("at") <= now + minutes * 60_000L && !marked(it) }

    /** The queue, without what "Não perturbe" keeps. */
    fun waiting(mode: String) = jobs.filter { it.getString("mode") == mode && it.optBoolean(AWAITING) && !it.optBoolean(KEPT) }
        .sortedWith(byRing)

    /** What "Não perturbe" keeps to ring when it ends. */
    fun kept() = jobs.filter { it.optBoolean(KEPT) }.sortedWith(byRing)

    /** The notifications of all of them are out. */
    fun keptShown() { for (job in kept()) job.put(KEPT_SHOWN, true) }

    /** Whether "Não perturbe" is on for this one, whatever its time: until it ends, nothing of it makes a sound, not even its notice. */
    fun marked(job: JSONObject) = quiet?.chooses(job) == true

    /** Whether "Não perturbe" keeps this one, still to come, from ringing at its time. */
    fun silenced(job: JSONObject) = job.optString("mode") == ALARM && marked(job) && quiet?.over(job.getLong("at")) == false

    /** Turns "Não perturbe" on, or changes it while on. False when it would keep nothing or is already over. */
    fun setQuiet(next: Quiet, now: Long): Boolean {
        if (next.empty || next.over(now)) return false
        quiet = next
        followQuiet(now)
        return true
    }

    /** Turns it off: what it kept goes on in the queue. */
    fun endQuiet(now: Long) {
        quiet = null
        followQuiet(now)
    }

    /**
     * Brings the queue up to "Não perturbe" as it is now, and tells if anything changed; doing it again changes nothing. Nothing is
     * kept without it: in doubt, it rings.
     */
    fun followQuiet(now: Long): Boolean {
        var changed = quiet?.over(now) == true
        if (changed) quiet = null
        for (job in jobs) if (job.optString("mode") == ALARM && !job.optBoolean(KEPT)) {
            // One already in the queue may have come before its own time, along with another, or wait there for long, as the panel's.
            val stops = if (job.optBoolean(AWAITING)) marked(job)
                else job.getLong("at") <= now && silenced(job) && !lost(job, now)
            if (!stops) continue
            if (!job.optBoolean(AWAITING)) job.put(AWAITING, true).put("signature", signatures.optString(job.getString("source")))
            job.remove(PUT_OFF)
            job.put(KEPT, true)
            job.remove(RING_UNTIL)
            job.remove(PRESENTED)
            changed = true
        }
        for (job in kept()) if (!marked(job)) {
            job.remove(KEPT)
            job.remove(KEPT_SHOWN)
            tellMissed(job, now)
            changed = true
        }
        joinCases()
        // The same alarm of several days rings only once: the latest.
        val older = kept().groupBy { it.getString("source") }.flatMap { (_, days) -> days.dropLast(1) }
        if (older.isEmpty()) return changed
        jobs = jobs.filterNot { job -> older.any { it === job } }
        handled = handled + older.map { handledEntry(it, now) }
        return true
    }

    /** It rings long after its time: until he handles it, it says when that was. */
    private fun tellMissed(job: JSONObject, now: Long) {
        if (!domoAlarm(job) && !job.has(MISSED) && now - job.getLong("at") >= MISSED_AFTER) job.put(MISSED, job.getLong("at"))
    }

    /** When Android has to wake the Life for the next alert of this [mode]: also one whose time passed and still goes out. */
    fun nextDue(mode: String, now: Long, unlocked: Boolean = true): Long? = (jobs.filter {
        it.getString("mode") == mode && !it.optBoolean(AWAITING) && !silenced(it) && !lost(it, now) && (unlocked || !needsTexts(it, now))
    }.map { it.getLong("at") } + listOfNotNull(quietRelease(now).takeIf { mode == ALARM })).minOrNull()

    /** What is due before "Não perturbe" ends, and will not ring then. */
    private fun silent(now: Long) = jobs.filter { idleAlarm(it) && silenced(it) && !lost(it, now) }

    /** When "Não perturbe" ends, if it ends by itself. */
    private val quietEnd get() = quiet?.until?.takeIf { it != 0L }

    /** The same, only if something will ring then. */
    private fun quietRelease(now: Long): Long? = quietEnd?.takeIf { kept().isNotEmpty() || silent(now).isNotEmpty() }

    /** The next moment of "Não perturbe" at which nothing rings: something in silence is due, or it ends with nobody waiting. */
    fun nextQuiet(now: Long): Long? = silent(now).minOfOrNull { it.getLong("at") } ?: quietEnd?.takeIf { quietRelease(now) == null }

    /**
     * When to try again what is in the queue, if nothing happens before. The one that rings has until the end of its turn, but
     * only while the service is [ringing]: after a restart of the phone in the middle of it, waiting for the end is silence.
     */
    fun retryAt(mode: String, now: Long, ringing: Boolean): Long? {
        val pending = waiting(mode).ifEmpty { return null }
        val active = pending.firstOrNull { it.has(RING_UNTIL) }
        return if (ringing && active?.optBoolean(PRESENTED) == true) maxOf(active.getLong(RING_UNTIL), now + RETRY) else now + RETRY
    }

    // A restored screen may only attach to an existing turn. Looking it up
    // must never start a queued alarm, extend a deadline or consume a snooze.
    fun activeForScreen(commandKey: String, now: Long): JSONObject? = jobs.firstOrNull {
        it.optBoolean(AWAITING) && it.optString("mode") == ALARM &&
            it.optLong(RING_UNTIL) > now && RingingAlarm(it).commandKey == commandKey
    }

    fun selectAlarm(now: Long): JSONObject? {
        // Alarms with their own tone wait for the standard ones, so their sound comes last.
        val waiting = waiting(ALARM).sortedBy { customTone(it) }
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
        fun included(job: JSONObject) = everyTone || !needsAction(job)
        if (!included(current)) return emptyList()
        val others = waiting(ALARM).filter { !sameOccurrence(it, current) && included(it) }
        // The length picked for all of them is of the common alarms: a guest does not wait for hours along with them.
        val finished = (listOf(current) + others).mapNotNull { job -> finish(job, now, snooze = true, chosen.takeUnless { domoCase(job) }) }
        // Only now: each one that snoozes can still change when the ones before it return.
        for (turn in finished) turn.snoozed?.let { it.put(TOGETHER, it.getLong("at")) }
        return finished
    }

    /**
     * The event notification's buttons, in the order they ring: the event's own two alarms closest to its start, only
     * shown, and, while it has fewer than two, the usual leads (1 hour, then 30 minutes) still free and ahead, to create.
     * [event] is the notification's job: its occurrence names the event's alarms, its source the ones its buttons made.
     */
    fun quickChoices(event: JSONObject, start: Long, now: Long): List<QuickChoice> {
        val occurrence = occurrenceOf(event)
        val made = "${event.optString("source")}:$start:"
        val own = jobs.filter {
            it.optString("mode") == ALARM && !it.optBoolean("snoozed") && originalTime(it) <= start &&
                ((occurrence.isNotEmpty() && it.optString("id").startsWith("$occurrence:")) || it.optString(QUICK).startsWith(made) ||
                    // Once the app saves a button's alarm, it rings as a standalone alarm whose id still names the event.
                    it.optString("id").startsWith("quick-$made"))
        }.map(::originalTime).distinct().sortedDescending().take(2)
        fun silent(at: Long) = jobs.filter { it.optString("mode") == ALARM && !it.optBoolean("snoozed") && it.getLong("at") == at }
            .run { isNotEmpty() && all(::silenced) }
        val offered = quickLeads.mapNotNull { minutes ->
            val at = start - minutes * 60_000L
            // Another alarm at that very time already wakes for it: shown as existing, never doubled.
            val other = jobs.any { it.optString("mode") == ALARM && !it.optBoolean("snoozed") && it.getLong("at") == at }
            if (at in own || at <= now + 60_000L) null else QuickChoice(minutes, at, other, silent(at))
        }.take(2 - own.size)
        return (own.map { QuickChoice(((start - it) / 60_000L).toInt(), it, true, silent(it)) } + offered).sortedBy { it.at }
    }

    /**
     * Creates the alarm an event notification's button asked for. It rings natively until the app saves it in the
     * agenda and acknowledges it; [template] carries the user's default alarm settings.
     */
    fun addQuick(notice: JSONObject, start: Long, minutes: Int, template: JSONObject, now: Long): JSONObject? {
        val choice = quickChoices(notice, start, now).firstOrNull { it.minutes == minutes } ?: return null
        if (choice.exists) return null
        val event = notice.getString("source")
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

    /**
     * The panel has something of this [kind] waiting for the host. One alarm speaks for all of the same kind: while it rings
     * or waits in the queue nothing changes, and one in snooze rings now, as what arrived is new. One that "Não perturbe" keeps
     * shows its notification again, if it was swiped away. Gives the alarm to title.
     */
    fun ringDomo(kind: String, now: Long): JSONObject {
        jobs.firstOrNull { it.getString("source") == domoSource(kind) && !idleAlarm(it) }?.let { return it.apply { remove(KEPT_SHOWN) } }
        return newDomo(kind, now, now)
    }

    /**
     * He put the alarm of this [kind] off to [at] on the panel, or before it ever rang: it waits in snooze until then, also one that
     * rings now. Gives the alarm to title, or null if it already waits for that time.
     */
    fun holdDomo(kind: String, at: Long, now: Long): JSONObject? {
        if (jobs.any { it.getString("source") == domoSource(kind) && idleAlarm(it) && it.getLong("at") == at }) return null
        return newDomo(kind, at, now).put("snoozed", true)
    }

    /** In place of the one there was. */
    private fun newDomo(kind: String, at: Long, now: Long, source: String = domoSource(kind)): JSONObject {
        signatures.put(source, DOMO)
        val job = JSONObject().put("id", "$source:$now").put("source", source).put("at", at).put("mode", ALARM).put(DOMO, kind)
            .put("ringMinutes", DOMO_RING).put("snooze", DOMO_SNOOZE).put("vibrate", true)
        jobs = jobs.filterNot { it.getString("source") == source } + job
        return job
    }

    /** The alarms that speak for this [kind]: waiting, ringing or in snooze, but not one lost before it could ring. */
    fun domos(kind: String, now: Long) = jobs.filter { it.optString(DOMO) == kind && !(idleAlarm(it) && lost(it, now)) }

    /** The only one, for the list of prices. */
    fun domo(kind: String, now: Long) = domos(kind, now).firstOrNull()

    /**
     * The guests' cases of this [kind] [open] on the panel now, by [caseKey]. Each is in one alarm: a solved one leaves it, and an alarm
     * without any ends, also while it rings. One in no alarm rings now, in the alarm he did not put off, if there is one: whatever goes
     * wrong, nothing open is left without an alarm. One from before the cases were kept speaks for those already [told]. [wake]: the
     * panel is back after too long without an answer, and what only waited for it rings. Tells if anything changed.
     */
    fun followCases(kind: String, open: List<String>, told: Set<String>, wake: Boolean, now: Long): Boolean {
        fun all() = jobs.filter { it.optString(DOMO) == kind }
        val before = all().map(JSONObject::toString)
        val here = domos(kind, now).onEach { job -> job.put(CASES, JSONArray((if (job.has(CASES)) casesOf(job) else told).filter(open::contains))) }
            .filter { casesOf(it).isNotEmpty() }
        jobs = jobs.filterNot { it.optString(DOMO) == kind } + here
        val alone = open - here.flatMap(::casesOf).toSet()
        val calling = here.firstOrNull { !it.optBoolean(PUT_OFF) }
        if (calling != null && !idleAlarm(calling)) {
            if (alone.isNotEmpty()) calling.put(CASES, JSONArray(casesOf(calling) + alone)).remove(KEPT_SHOWN)
        } else if (alone.isNotEmpty() || wake && calling != null) {
            val source = calling?.getString("source") ?: domoSource(kind).takeIf { own -> here.none { it.getString("source") == own } } ?: "${domoSource(kind)}:$now"
            newDomo(kind, now, now, source).put(CASES, JSONArray(calling?.let(::casesOf).orEmpty() + alone))
        }
        return all().map(JSONObject::toString) != before
    }

    /** One put off that is back finds another of its kind calling him: they become one, or both would ring in turns, every few minutes. */
    private fun joinCases() {
        for (calling in jobs.filter { domoCase(it) && !it.optBoolean(PUT_OFF) }.groupBy { it.getString(DOMO) }.values) if (calling.size > 1) {
            val stays = calling.firstOrNull { it.has(RING_UNTIL) } ?: calling.firstOrNull { it.optBoolean(AWAITING) } ?: calling.first()
            stays.put(CASES, JSONArray(calling.flatMap(::casesOf).toSet())).remove(KEPT_SHOWN)
            jobs = jobs.filterNot { job -> job !== stays && calling.any { it === job } }
        }
    }

    /** Nothing of this [kind] waits on the panel anymore, solved or archived there: its alarm ends, also while it rings. */
    fun endDomo(kind: String): Boolean {
        val before = jobs.size
        jobs = jobs.filterNot { it.optString(DOMO) == kind }
        return jobs.size != before
    }

    /** When the alarm of a [request] will ring: nothing once it was turned off or rang. */
    private fun quickTime(request: JSONObject) = jobs.firstOrNull {
        it.optString(QUICK) == request.getString("key") && idleAlarm(it) && (!it.optBoolean("snoozed") || it.has(POSTPONED))
    }?.getLong("at")

    /** The alarms for the app to save, each at the time it rings now: the user may have moved it, or turned it off, on its notice. */
    fun quickRequests() = quickRequests.mapNotNull { request -> quickTime(request)?.let { JSONObject(request.toString()).put("at", it) } }

    /**
     * The app saved these alarms in the agenda: its own plan rings them from now on. One moved after the app read it is not in
     * that plan at its new time, and stays.
     */
    fun acknowledgeQuick(keys: Set<String>): Boolean {
        if (keys.isEmpty() || quickRequests.none { it.getString("key") in keys }) return false
        quickRequests = quickRequests.filterNot { it.getString("key") in keys }
        fun planned(job: JSONObject) = jobs.any {
            it.getString("id").startsWith("$QUICK-${job.optString(QUICK)}:") && it.getLong("at") / 60_000L == job.getLong("at") / 60_000L
        }
        jobs = jobs.filterNot {
            it.optString(QUICK) in keys && idleAlarm(it) && (!it.optBoolean("snoozed") || it.has(POSTPONED) && planned(it))
        }
        return true
    }

    /** The ones the notice of the queue speaks of: they snoozed together and return at [at]. */
    fun queueSnoozes(at: Long, now: Long) =
        pendingSnoozes().filter { at > now && it.getLong("at") == at && it.optLong(TOGETHER) == at && !domoAlarm(it) }

    /**
     * What the notice of the queue says now, or null when it has nothing to follow. On screen, it speaks of the alarms that return
     * at [onScreen]. Gone with the last of them, it is back when "Desfazer" brings one; closed by the user, it stays closed, until
     * Android itself [dropped] the notifications.
     */
    fun followQueue(onScreen: Long?, now: Long, dropped: Boolean = false): QueueNotice? {
        val at = onScreen ?: queueNotice.takeIf { queueEmptied || dropped } ?: return null
        val rings = queueSnoozes(at, now)
        val notice = QueueNotice(at, rings, back = queueEmptied && rings.isNotEmpty(), changed = queueNotice != at || queueEmptied != rings.isEmpty())
        queueNotice = at
        queueEmptied = rings.isEmpty()
        return notice
    }

    /**
     * "+30 min" on the notice of the whole queue in snooze: the alarms it names return later, still together, and no other
     * one moves. One that lands in its alarm's pause ends.
     */
    fun extendSnoozes(at: Long, minutes: Int, now: Long): Boolean {
        val group = queueSnoozes(at, now)
        val back = at + minutes * 60_000L
        for (job in group) job.put("at", back).put(TOGETHER, back)
        jobs = jobs.filterNot { job -> group.any { it === job } && inPause(back, pauses.optJSONObject(job.getString("source"))) }
        return group.isNotEmpty()
    }

    /**
     * Takes one upcoming alarm to another time, earlier or later. The repetition stays as it is: only this occurrence
     * moves. A snooze also moves alone, even when others return at the same time: several only move together when the user
     * asks for all of them. A moved one taken to its own time is no longer moved.
     * Nothing changes when the alarm is no longer waiting or the new time already passed, falls in its pause or leaves a guest waiting too long.
     */
    fun move(source: String, at: Long, to: Long, now: Long): Boolean {
        val job = jobs.firstOrNull {
            idleAlarm(it) && it.getString("source") == source && it.getLong("at") == at
        } ?: return false
        if (to == at || to <= now || inPause(to, pauses.optJSONObject(source)) || domoCase(job) && to > now + LONGEST_CASE * 60_000L) return false
        if (domoCase(job)) job.put(PUT_OFF, true)
        if (job.optBoolean("snoozed")) {
            if (job.optLong(POSTPONED) == to) backToOwnTime(listOf(job), now) else job.put("at", to)
            return true
        }
        // The app's next plan still has this occurrence: its identity stays recorded, as when it is dismissed.
        handled = handled + handledEntry(job, now).put("dispensed", true).put("source", source)
        jobs = jobs.filterNot { it === job } + JSONObject(job.toString()).put("id", "${job.getString("id")}:snooze:$now")
            .put("at", to).put("snoozed", true).put(POSTPONED, at).put("signature", signatures.optString(source))
        return true
    }

    /**
     * "Reativar hoje": [job], whose own time passed, rings once more at [at], alone and once, even if the alarm is switched
     * off. Nothing changes while it rings or already waits for another time, or when [at] passed or falls in its pause.
     */
    fun ringAgain(job: JSONObject, at: Long, now: Long): Boolean {
        val source = job.getString("source")
        val current = jobs.filterNot { lostSnooze(it, now) }
        if (at <= now || inPause(at, pauses.optJSONObject(source)) || current.any { other ->
                other.getString("source") == source && other.optString("mode") == ALARM && (!idleAlarm(other) || other.optBoolean("snoozed"))
            }) return false
        // One switched off is not in the plan: from the next one on, the app sends its signature too.
        if (!signatures.has(source)) signatures.put(source, "")
        jobs = current + JSONObject(job.toString()).put("id", "${job.getString("id")}:snooze:$now").put("at", at)
            .put("snoozed", true).put(POSTPONED, job.getLong("at")).put(AGAIN, true)
        return true
    }

    /** The alarms [ringAgain] still keeps: waiting, ringing or snoozed. */
    fun reactivated() = jobs.filter { it.optBoolean(AGAIN) }.map { it.getString("source") }.distinct()

    /**
     * The list after the whole queue snoozed: these alarms return later than they already would, by [minutes] or their own
     * snooze; with different ones, the app's default, so those that return together still do. Each time adds to the last.
     * One that lands in its alarm's pause ends. A ring of theirs that was postponed is not in that list and stays.
     */
    fun resnooze(sources: Set<String>, minutes: Int?, now: Long): Boolean {
        val moved = snoozes(now).filter { !it.has(POSTPONED) && !domoAlarm(it) && it.getString("source") in sources }
        if (moved.isEmpty()) return false
        val length = minutes ?: moved.map { snoozeMinutes(it) }.toSet().singleOrNull() ?: snoozeMinutes(moved.first(), GROUP_SNOOZE)
        for (job in moved) job.put("at", laterReturn(job.getLong("at"), length, now))
        jobs = jobs.filterNot { job -> moved.any { it === job } && inPause(job.getLong("at"), pauses.optJSONObject(job.getString("source"))) }
        return true
    }

    fun presented(job: JSONObject): Boolean {
        val active = jobs.firstOrNull { it.has(RING_UNTIL) && sameOccurrence(it, job) } ?: return false
        active.put(PRESENTED, true)
        return true
    }

    /** These reminders went out. One of an event that went out without its texts stays, to be completed once. */
    fun finishReminders(delivered: List<JSONObject>, now: Long): Boolean {
        val sent = delivered.associateBy { it.getString("id") to it.getLong("at") }
        fun sentAs(job: JSONObject) = sent[job.getString("id") to job.getLong("at")]
        val finished = jobs.filter { it.getString("mode") == REMINDER && it.optBoolean(AWAITING) && sentAs(it) != null }
        if (finished.isEmpty()) return false
        val (untitled, completed) = finished.partition { it.has(EVENT_AT) && !it.optBoolean(UNTITLED) && sentAs(it)?.has("reminder") == false }
        for (job in untitled) job.put(UNTITLED, true).remove(AWAITING)
        jobs = jobs.filterNot { job -> completed.any { it === job } }
        handled = handled + completed.map { job ->
            JSONObject().put("id", job.getString("id")).put("at", job.getLong("at")).put("handledAt", now)
        }
        return true
    }

    /** Snoozes waiting to ring again; a snooze that is ringing now belongs to the ring screen. */
    fun snoozes(now: Long) = jobs.filter {
        it.optBoolean("snoozed") && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) && !lost(it, now)
    }.sortedWith(byRing)

    private fun groupKey(job: JSONObject) = "${job.getString("id")}|${job.getLong("at")}"

    /** How long before its ring the alarm is in the notifications by itself: a snooze or a postponed one, 2 hours. */
    private fun noticeReach(job: JSONObject): Long =
        if (job.optBoolean("snoozed")) UPCOMING_WINDOW else job.optLong(NOTICE_LEAD) * 60_000L

    /** The group the alarm should be in now: by its own notice or because it already was in the notifications. */
    private fun dueGroup(job: JSONObject, now: Long): NoticeGroup? {
        val at = job.getLong("at")
        return if (at - now <= noticeReach(job) || grouped.has(groupKey(job))) alarmGroup(at, now) else null
    }

    /** The alarms still to come. Only they have a notice: "Dispensar" does not reach one that is already in the queue. */
    fun ahead(now: Long) = jobs.filter { idleAlarm(it) && it.getLong("at") > now }

    /** The next [count] rings, for the list after the queue, but the ones it already [shown] has, by source and time, and the panel's, which are not in it. */
    fun upcoming(shown: Set<Pair<String, Long>>, now: Long, count: Int = 5) =
        ahead(now).filterNot { domoAlarm(it) || silenced(it) || it.getString("source") to it.getLong("at") in shown }.sortedWith(byRing).take(count)

    /** These rings still to come, by source and time, ring later: by [minutes] or their own snooze, counted from the time of each; with different ones, the app's default. */
    fun postpone(rings: List<Pair<String, Long>>, minutes: Int?, now: Long): Boolean {
        val jobs = ahead(now).filter { it.getString("source") to it.getLong("at") in rings }
        val length = minutes ?: jobs.map { snoozeMinutes(it) }.toSet().singleOrNull() ?: snoozeMinutes(jobs.firstOrNull() ?: return false, GROUP_SNOOZE)
        return jobs.map { move(it.getString("source"), it.getLong("at"), laterReturn(it.getLong("at"), length, now), now) }.any { it }
    }

    /**
     * The notifications to show when an alarm entered a group, by the clock or by a change such as a snooze, or when its
     * notice, in [noticed], is due: that whole group, in order, with every alarm that rings in it, even one without a
     * notice. Empty when no group changed, so the notifications the user closed stay closed.
     */
    fun enterGroups(now: Long, noticed: Set<String> = emptySet()): List<JSONObject> {
        val due = ahead(now).mapNotNull { job -> dueGroup(job, now)?.let { job to it } }
        val entered = due.filter { (job, group) -> job.getString("id") in noticed || grouped.optString(groupKey(job)) != group.name }
            .map { it.second }.toSet()
        val members = (due + ahead(now).filter { it.getLong("at") - now <= UPCOMING_WINDOW }.map { it to alarmGroup(it.getLong("at"), now) })
            .filter { it.second in entered }.distinct()
        grouped = JSONObject()
        for ((job, group) in due + members) grouped.put(groupKey(job), group.name)
        return members.map { it.first }.sortedWith(byRing)
    }

    /** Android dropped the notifications: the next [enterGroups] shows the groups again, and those kept have theirs again too. */
    fun forgetGroups() {
        grouped = JSONObject()
        for (job in jobs) job.remove(KEPT_SHOWN)
    }

    /** When [enterGroups] next has something to show by the clock alone. */
    fun nextGroupChange(now: Long): Long? = ahead(now).mapNotNull { job ->
        val at = job.getLong("at")
        val group = dueGroup(job, now)
        when {
            group == null -> (at - noticeReach(job)).takeIf { it < at }
            grouped.optString(groupKey(job)) != group.name -> now
            group == NoticeGroup.LATER -> at - NEAR_WINDOW
            else -> null
        }
    }.minOrNull()

    /**
     * The events already notified that did not start yet, or, for a whole day, did not end: the latest reminder of each
     * one, in order. An event removed, completed or moved since then is left out.
     */
    fun noticedEvents(delivered: List<JSONObject>, now: Long): List<JSONObject> = delivered.filter { job ->
        val reminder = job.optJSONObject("reminder") ?: return@filter false
        val source = job.getString("source")
        reminder.optLong(if (reminder.has("allDay")) "end" else "start") > now &&
            signatures.has(source) && job.optString("signature") == signatures.optString(source)
    }.associateBy(::eventTag).values.sortedBy(::eventStart)

    /** This event, already notified, as the plan of now knows it. */
    fun signed(event: JSONObject) = JSONObject(event.toString()).put("signature", signatures.optString(event.getString("source")))

    /**
     * Stops the snoozes of one alarm. A postponed ring goes back to its own time when that is still ahead: the app's plan
     * does not change, so it would not bring the occurrence back by itself.
     */
    fun cancelSnooze(source: String, now: Long): Boolean {
        val cancelled = snoozes(now).filter { it.getString("source") == source }
        if (cancelled.isEmpty()) return false
        backToOwnTime(cancelled, now)
        return true
    }

    private fun backToOwnTime(moved: List<JSONObject>, now: Long) {
        val restored = moved.filter { it.has(POSTPONED) && it.getLong(POSTPONED) > now }.map { job ->
            JSONObject(job.toString()).put("id", job.getString("id").substringBefore(":snooze:")).put("at", job.getLong(POSTPONED))
                .apply { remove("snoozed"); remove(POSTPONED); remove("signature") }
        }
        val back = restored.map { it.getString("id") to it.getLong("at") }.toHashSet()
        handled = handled.filterNot { it.optBoolean("dispensed") && (it.getString("id") to it.getLong("at")) in back }
        jobs = jobs.filterNot { job -> moved.any { it === job } } + restored
    }

    fun pendingAlarm(id: String, at: Long, snoozed: Boolean): JSONObject? = jobs.firstOrNull {
        idleAlarm(it) && it.optString("id") == id && it.optLong("at") == at && it.optBoolean("snoozed") == snoozed
    }

    fun dismissPending(id: String, at: Long, snoozed: Boolean, now: Long, undoable: Boolean = false): Boolean {
        val job = pendingAlarm(id, at, snoozed) ?: return false
        jobs = jobs.filterNot { it === job }
        recordDismissal(job, if (snoozed && !job.has(POSTPONED)) "snooze" else "upcoming", now, undoable)
        if (!snoozed) {
            // A schedule refresh may still contain this occurrence. Remember its
            // exact identity without changing the repeating alarm or its settings.
            handled = handled + handledEntry(job, now).put("dispensed", true).put("source", job.getString("source"))
        }
        return true
    }

    /**
     * "Dispensar" and "Desativar" in the app, which turn the upcoming alarm, the postponed one or the snooze off as the
     * notification does, and also one whose turn in the queue did not come yet. The app's own plan already leaves out an
     * upcoming occurrence it dismissed.
     */
    fun dismissWaiting(source: String, at: Long, now: Long): Boolean {
        val found = jobs.filter {
            it.optString("mode") == ALARM && !it.has(RING_UNTIL) && it.getString("source") == source && it.getLong("at") == at
        }
        val job = found.firstOrNull() ?: return false
        jobs = jobs.filterNot { other -> found.any { it === other } }
        recordDismissal(job, if (job.optBoolean("snoozed") && !job.has(POSTPONED)) "snooze" else "upcoming", now, undoable = true)
        return true
    }

    /** The rings turned off in the app that "Desfazer" can still bring back. */
    fun undoable(): List<JSONObject> = dismissals.mapNotNull { it.optJSONObject(UNDO) }

    /**
     * "Desfazer" in the app, after [dismissWaiting], or in the list after the queue: the ring waits again, as it was, also in the queue, and leaves the
     * recent list. Gives the ring that is back, if it can still ring.
     */
    fun undoDismissal(source: String, at: Long, now: Long): JSONObject? {
        val record = dismissals.lastOrNull { it.optJSONObject(UNDO)?.run { getString("source") == source && getLong("at") == at } == true } ?: return null
        dismissals = dismissals.filterNot { it === record }
        val job = record.getJSONObject(UNDO)
        // Its notification left with it.
        job.remove(KEPT_SHOWN)
        // One in the queue is late only because others rang before it.
        val since = if (job.optBoolean(AWAITING)) record.getLong("dismissedAt") else at
        if (since < now - MAX_DELAY || jobs.any { sameOccurrence(it, job) }) return null
        handled = handled.filterNot { it.optBoolean("dispensed") && sameOccurrence(it, job) }
        jobs = jobs + job
        return job
    }

    /**
     * Records a dismissed alarm: how ("ring" on the ringing screen, "upcoming" before it rang,
     * "snooze" while snoozed), its time and the moment. Each new one clears those older than 12 hours. An [undoable] one
     * keeps the ring itself.
     */
    private fun recordDismissal(job: JSONObject, how: String, now: Long, undoable: Boolean = false) {
        // The panel's own list keeps what happened to these.
        if (domoAlarm(job)) return
        // A snooze pulled forward by another alarm rang before its own time, and one missed, long after it: record when it really rang.
        val rang = if (how == "ring" && job.has(RING_UNTIL)) job.getLong(RING_UNTIL) - RingingAlarm(job).ringMillis else job.getLong("at")
        val entry = JSONObject().put("source", job.getString("source")).put("at", if (job.has(MISSED)) rang else minOf(rang, job.getLong("at")))
            .put("dismissedAt", now).put("how", how).put(OWN_TIME, originalTime(job))
        if (undoable) entry.put(UNDO, job)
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

    /** "Desfazer" of a change that had brought this ring back: it is dismissed again, as it was before. */
    fun dispenseAgain(source: String, at: Long, now: Long): Boolean {
        val job = jobs.firstOrNull {
            idleAlarm(it) && !it.optBoolean("snoozed") && it.getString("source") == source && it.getLong("at") == at && at > now
        } ?: return false
        jobs = jobs.filterNot { it === job }
        handled = handled + handledEntry(job, now).put("dispensed", true).put("source", source)
        return true
    }

    private fun handledEntry(job: JSONObject, now: Long) =
        JSONObject().put("id", job.getString("id")).put("at", job.getLong("at")).put("handledAt", now)

    /**
     * [chosen]: a snooze length the user picked on the screen or the notification, for this alarm alone. [byUser]: he handled it;
     * one that only ran out of its time still says, when it is back, that it was missed.
     */
    fun finish(job: JSONObject, now: Long, snooze: Boolean, chosen: Int? = null, byUser: Boolean = true): AlarmFinish? {
        val current = jobs.firstOrNull { it.optBoolean(AWAITING) && sameOccurrence(it, job) } ?: return null
        jobs = jobs.filterNot { it === current }
        handled = handled + handledEntry(current, now)
        val returns = snooze || domoAlarm(current)
        if (!returns) recordDismissal(current, "ring", now)
        if (returns) {
            val alarm = RingingAlarm(current)
            val source = current.getString("source")
            val signature = current.optString("signature")
            val valid = signatures.has(source) && (signature.isEmpty() || signatures.optString(source) == signature)
            if (!valid) return AlarmFinish(null, job = current)
            // The near snoozes return together, the snooze counted from this latest snooze; a longer one keeps its time.
            // One shared snooze length keeps it; mixed lengths use the app's default. A chosen length is only for this alarm.
            // The panel's alarms neither drag the others into their short snooze nor go along with them.
            val alone = chosen != null || domoAlarm(current)
            val group = if (alone) emptyList() else nearSnoozes(now, snoozeMinutes(current, GROUP_SNOOZE)).filterNot(::domoAlarm)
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
                    // Its turn may end at the very moment "Não perturbe" is turned on.
                    remove(KEPT)
                    remove(KEPT_SHOWN)
                    if (byUser) remove(MISSED)
                    put(ORIGINAL, originalTime(current))
                    // From here on it is a common snooze.
                    remove(POSTPONED)
                    put("id", "${alarm.id.substringBefore(":snooze:")}:snooze:$now")
                    put("at", at)
                    put("snoozed", true)
                    if (chosen != null && domoCase(current)) put(PUT_OFF, true)
                }
                jobs = jobs + delayed
                return AlarmFinish(delayed, current)
            }
        }
        return AlarmFinish(null, job = current)
    }
}
