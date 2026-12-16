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
