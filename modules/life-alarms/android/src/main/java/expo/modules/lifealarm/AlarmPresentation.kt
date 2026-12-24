package expo.modules.lifealarm

import android.content.Context
import org.json.JSONObject

/**
 * The user's own texts of each alert (title, tone, event details). They stay out of the plan, which is read before
 * the first unlock, and go back to it only after the phone is unlocked.
 */
internal object AlarmPresentation {
    private fun sourceKeyOf(job: JSONObject) = "${job.getString("source")}:${job.optString("mode")}:${job.has("alarmAt")}"

    fun keyOf(job: JSONObject) =
        if (job.optString("mode") == REMINDER && !job.has("alarmAt")) "event:${job.getString("id")}"
        else sourceKeyOf(job)

    /** Replaces every text by the ones of [jobs]. */
    fun save(c: Context, jobs: List<JSONObject>) {
        val updated = JSONObject()
        for (job in jobs) {
            val item = JSONObject().put("title", job.optString("title"))
            job.optString("toneUri").takeIf { it.isNotEmpty() }?.let { item.put("toneUri", it) }
            job.optJSONObject("reminder")?.let { item.put("reminder", it) }
            job.optJSONObject("quickAlarm")?.let { item.put("quickAlarm", it) }
            updated.put(keyOf(job), item)
        }
        check(AlarmStorage.details(c).edit().putString("presentation", updated.toString()).commit())
    }

    fun read(c: Context) =
        if (AlarmSystem.unlocked(c)) JSONObject(AlarmStorage.details(c).getString("presentation", null)
            ?: AlarmStorage.details(c, AlarmStorage.LEGACY).getString("presentation", "{}") ?: "{}") else JSONObject()

    /** The alert with the texts [read] gave back. */
    fun restore(job: JSONObject, saved: JSONObject): JSONObject {
        val presentation = saved.optJSONObject(keyOf(job))
            ?: saved.optJSONObject(sourceKeyOf(job)) ?: return job
        return JSONObject(job.toString()).apply {
            presentation.optString("title").takeIf { it.isNotEmpty() }?.let { put("title", it) }
            presentation.optString("toneUri").takeIf { it.isNotEmpty() }?.let { put("toneUri", it) }
            presentation.optJSONObject("reminder")?.let { put("reminder", it) }
            presentation.optJSONObject("quickAlarm")?.let { put("quickAlarm", it) }
        }
    }

    /** The texts of one alert created natively, without touching the others. It rings even with no room left to keep them. */
    fun add(c: Context, job: JSONObject, title: String, toneUri: String) {
        val saved = read(c).put(keyOf(job), JSONObject().put("title", title).apply { if (toneUri.isNotEmpty()) put("toneUri", toneUri) })
        runCatching { check(AlarmStorage.details(c).edit().putString("presentation", saved.toString()).commit()) }
            .onFailure { AlarmDiagnostics.failure(c, "Gravação do nome do despertador", it) }
    }

    /** The alert as the plan keeps it: of an event, only when it starts and, for whole days, when it ends. */
    fun strip(job: JSONObject) = JSONObject(job.toString()).apply {
        eventStart(job).takeIf { it > 0L }?.let { put(EVENT_AT, it) }
        job.optJSONObject("reminder")?.takeIf { it.has("allDay") && it.has("end") }?.let { put(EVENT_UNTIL, it.getLong("end")) }
        remove("title")
        remove("toneUri")
        remove("reminder")
        // Used only to draw the event notification; it can hold the address of the user's tone.
        remove("quickAlarm")
    }
}
