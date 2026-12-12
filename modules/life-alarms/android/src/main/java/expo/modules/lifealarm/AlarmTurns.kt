package expo.modules.lifealarm

import org.json.JSONArray
import org.json.JSONObject

internal class RingingAlarm(val job: JSONObject) {
    val id: String = job.getString("id")
    val at: Long = job.getLong("at")
    val title: String = job.optString("title", "Despertador")
    val commandKey = "$id:$at"
    val ringMillis: Long = job.optInt("ringMinutes", 5).coerceIn(1, 24 * 60 - 1) * 60_000L

    fun snoozeAt(now: Long): Long = now + job.optInt("snooze", 10).coerceIn(1, 24 * 60 - 1) * 60_000L
}

internal const val MAX_DELAY = 30 * 60_000L
internal const val AWAITING = "awaiting"
internal const val RING_UNTIL = "ringUntil"
internal const val PRESENTED = "presented"

internal fun objects(array: JSONArray) = (0 until array.length()).mapNotNull(array::optJSONObject)
internal fun inPause(at: Long, pause: JSONObject?) = pause != null &&
    at >= pause.optLong("startAt", Long.MIN_VALUE) && at < pause.optLong("endBefore", Long.MAX_VALUE)

internal data class AlarmFinish(val snoozed: JSONObject?)

internal class AlarmTurns(json: JSONObject = JSONObject()) {
    var jobs = objects(json.optJSONArray("jobs") ?: JSONArray())
        private set
    private var handled = objects(json.optJSONArray("handled") ?: JSONArray())
    private var signatures = json.optJSONObject("signatures") ?: JSONObject()
    private var pauses = json.optJSONObject("pauses") ?: JSONObject()
    private var replenishAt = json.optLong("replenishAt")

    val needsRenewal get() = jobs.isNotEmpty() || replenishAt != 0L
    val renewalTime get() = replenishAt

    fun encode() = JSONObject().put("jobs", JSONArray(jobs)).put("handled", JSONArray(handled))
        .put("signatures", signatures).put("pauses", pauses).put("replenishAt", replenishAt)

    private fun sameOccurrence(first: JSONObject, second: JSONObject) =
        first.getString("id") == second.getString("id") && first.getLong("at") == second.getLong("at")

    fun replace(incoming: List<JSONObject>, newSignatures: JSONObject, newPauses: JSONObject, generatedAt: Long, renewAt: Long) {
        handled = handled.filter {
            it.getLong("handledAt") >= generatedAt - 7 * 24 * 60 * 60_000L ||
                (it.optBoolean("dispensed") && it.getLong("at") > generatedAt)
        }
        val preserve = jobs.filter { job ->
            val source = job.getString("source")
            val signature = job.optString("signature", signatures.optString(source))
            val compatible = newSignatures.has(source) && (signature.isEmpty() || signature == newSignatures.optString(source))
            val at = job.getLong("at")
            job.has(RING_UNTIL) || compatible && !inPause(at, newPauses.optJSONObject(source)) &&
                (job.optBoolean(AWAITING) || job.optBoolean("snoozed") || at in (generatedAt - MAX_DELAY)..generatedAt)
        }
        val completed = handled.map { it.getString("id") to it.getLong("at") }.toHashSet()
        jobs = (preserve + incoming.filterNot { (it.getString("id") to it.getLong("at")) in completed })
            .distinctBy { it.getString("id") to it.getLong("at") }
        signatures = newSignatures
        pauses = newPauses
        replenishAt = renewAt
    }

    fun collect(mode: String, now: Long): Boolean {
        var changed = false
        jobs = jobs.filter { job ->
            if (job.getString("mode") != mode || job.optBoolean(AWAITING)) return@filter true
            val at = job.getLong("at")
            if (at > now) return@filter true
            changed = true
            if (at < now - MAX_DELAY) return@filter false
            val source = job.getString("source")
            job.put(AWAITING, true).put("signature", signatures.optString(source))
            true
        }
        return changed
    }

    fun waiting(mode: String) = jobs.filter { it.getString("mode") == mode && it.optBoolean(AWAITING) }
        .sortedBy { it.getLong("at") }

    // A restored screen may only attach to an existing turn. Looking it up
    // must never start a queued alarm, extend a deadline or consume a snooze.
    fun activeForScreen(commandKey: String, now: Long): JSONObject? = jobs.firstOrNull {
        it.optBoolean(AWAITING) && it.optString("mode") == "alarm" &&
            it.optLong(RING_UNTIL) > now && RingingAlarm(it).commandKey == commandKey
    }

    fun selectAlarm(now: Long): JSONObject? {
        val waiting = waiting("alarm")
        val next = waiting.firstOrNull { it.has(RING_UNTIL) } ?: waiting.firstOrNull() ?: return null
        if (!next.optBoolean(PRESENTED) && next.optLong(RING_UNTIL) <= now) {
            next.put(RING_UNTIL, now + RingingAlarm(next).ringMillis)
        }
        return next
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
    }

    fun cancelSnooze(source: String, now: Long): Boolean {
        val cancelled = snoozes(now).filter { it.getString("source") == source }
        if (cancelled.isEmpty()) return false
        jobs = jobs.filterNot { job -> cancelled.any { it === job } }
        return true
    }

    fun pendingAlarm(id: String, at: Long, snoozed: Boolean): JSONObject? = jobs.firstOrNull {
        it.optString("mode") == ALARM && !it.optBoolean(AWAITING) && !it.has(RING_UNTIL) &&
            it.optString("id") == id && it.optLong("at") == at && it.optBoolean("snoozed") == snoozed
    }

    fun dismissPending(id: String, at: Long, snoozed: Boolean, now: Long): Boolean {
        val job = pendingAlarm(id, at, snoozed) ?: return false
        jobs = jobs.filterNot { it === job }
        if (!snoozed) {
            // A schedule refresh may still contain this occurrence. Remember its
            // exact identity without changing the repeating alarm or its settings.
            handled = handled + handledEntry(job, now).put("dispensed", true).put("source", job.getString("source"))
        }
        return true
    }

    fun dispensed(now: Long) = handled.filter { it.optBoolean("dispensed") && it.getLong("at") > now }

    fun restoreDispensed(source: String, now: Long): Boolean {
        val restored = dispensed(now).filter { it.optString("source") == source }
        if (restored.isEmpty()) return false
        handled = handled.filterNot { it in restored }
        return true
    }

    private fun handledEntry(job: JSONObject, now: Long) =
        JSONObject().put("id", job.getString("id")).put("at", job.getLong("at")).put("handledAt", now)

    fun finish(job: JSONObject, now: Long, snooze: Boolean): AlarmFinish? {
        val current = jobs.firstOrNull { it.optBoolean(AWAITING) && sameOccurrence(it, job) } ?: return null
        jobs = jobs.filterNot { it === current }
        handled = handled + handledEntry(current, now)
        if (snooze) {
            val alarm = RingingAlarm(current)
            val at = alarm.snoozeAt(now)
            val source = current.getString("source")
            val signature = current.optString("signature")
            val valid = signatures.has(source) && (signature.isEmpty() || signatures.optString(source) == signature)
            if (valid && !inPause(at, pauses.optJSONObject(source))) {
                val delayed = JSONObject(current.toString()).apply {
                    remove(AWAITING)
                    remove(RING_UNTIL)
                    remove(PRESENTED)
                    put("id", "${alarm.id.substringBefore(":snooze:")}:snooze:$now")
                    put("at", at)
                    put("snoozed", true)
                }
                jobs = jobs + delayed
                return AlarmFinish(delayed)
            }
        }
        return AlarmFinish(null)
    }
}
