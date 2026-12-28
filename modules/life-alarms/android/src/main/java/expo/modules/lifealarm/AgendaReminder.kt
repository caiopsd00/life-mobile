package expo.modules.lifealarm

import org.json.JSONObject
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** When an upcoming, postponed or snoozed alarm rings: the time alone today, with the date on any other day. */
internal fun alarmNoticeText(at: Long, snoozed: Boolean, postponed: Boolean, now: Date, time: DateFormat, date: DateFormat): String {
    val ring = Date(at)
    val hour = time.format(ring)
    val moment = if (date.format(ring) == date.format(now)) hour else "${date.format(ring)} · $hour"
    return if (postponed) "Deslocado para $moment" else if (snoozed) "Até $moment" else moment
}

/** The day of [at] in a sentence: nothing for today, "ontem" or the date. */
private fun pastDay(at: Long, now: Date, date: DateFormat): String? {
    val day = date.format(Date(at))
    return if (day == date.format(now)) null else if (day == date.format(Date(now.time - DAY))) "ontem" else day
}
internal const val DAY = 24 * 60 * 60_000L

/** What an alarm that could not ring in its time says: "Era para tocar às 07:00". */
internal fun missedText(at: Long, now: Date, time: DateFormat, date: DateFormat): String {
    val day = pastDay(at, now, date)?.let { if (it == "ontem") "$it " else "em $it " }.orEmpty()
    return "Era para tocar ${day}às ${time.format(Date(at))}"
}

/** "desde 14:05", "desde ontem, 14:05". */
internal fun sinceText(at: Long, now: Date, time: DateFormat, date: DateFormat) =
    "desde ${pastDay(at, now, date)?.let { "$it, " }.orEmpty()}${time.format(Date(at))}"

/** When the notification of an event leaves: at its end or, in one without a duration, an hour after it starts. */
internal fun eventNoticeEnd(job: JSONObject): Long? {
    val reminder = job.optJSONObject("reminder") ?: return null
    val start = reminder.optLong("start").takeIf { it > 0L } ?: return null
    return reminder.optLong("end").takeIf { it > start } ?: (start + 60 * 60_000L)
}

/** The event of a notification ([job]) with what the app says of it now, or null when that shows nothing new. */
internal fun eventNow(job: JSONObject, event: JSONObject): JSONObject? {
    fun shown(item: JSONObject) = listOf(occurrenceOf(item), item.optString("source"), item.optString("title"), item.optJSONObject("reminder")?.toString())
    val now = JSONObject(job.toString())
    for (key in listOf("id", "source", "title", "reminder")) now.put(key, event.get(key))
    return now.takeIf { shown(it) != shown(job) }
}

internal fun agendaReminderText(reminder: JSONObject, now: Date, time: DateFormat, date: DateFormat): String? {
    val civilDay = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply {
        timeZone = date.timeZone
        isLenient = false
    }
    val today = civilDay.format(now)
    val allDay = reminder.optJSONObject("allDay")
    if (allDay != null) {
        val first = allDay.optString("first")
        val last = allDay.optString("last")
        if (first == today && last == today) return "Dia inteiro"
        // All-day dates are civil dates and do not move with the phone's time zone.
        val label = runCatching {
            val start = date.format(civilDay.parse(first) ?: return null)
            if (first == last) start else "$start – ${date.format(civilDay.parse(last) ?: return null)}"
        }.getOrNull() ?: return null
        return "$label · Dia inteiro"
    }
    val startAt = reminder.optLong("start", Long.MIN_VALUE)
    val endAt = reminder.optLong("end", Long.MIN_VALUE)
    if (startAt == Long.MIN_VALUE || endAt < startAt) return null
    val start = Date(startAt)
    val end = Date(endAt)
    val first = civilDay.format(start)
    val last = civilDay.format(end)
    val from = time.format(start)
    val to = time.format(end)
    return when {
        first != last -> "${date.format(start)} às $from – ${date.format(end)} às $to"
        first == today -> "$from – $to"
        else -> "${date.format(start)} · $from – $to"
    }
}
