package expo.modules.lifealarm

import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** The day of [at] by the calendar of [zone], as a count. */
private fun civilDay(at: Long, zone: TimeZone) = Math.floorDiv(at + zone.getOffset(at), DAY)

/** "sexta-feira" within the week, before or after [now]; from there on that name would be of another day: "sex., 18/12". */
private fun dayName(at: Long, now: Long, zone: TimeZone): String {
    val near = Math.abs(civilDay(at, zone) - civilDay(now, zone)) < 7
    return SimpleDateFormat(if (near) "EEEE" else "EEE, dd/MM", Locale("pt", "BR")).apply { timeZone = zone }.format(Date(at))
}

/** On a screen, read right then: "18:30", "amanhã às 07:00" or "sexta-feira às 07:00", as `ringLabel` in the app. */
internal fun screenMoment(at: Long, now: Long, time: DateFormat): String {
    val hour = time.format(Date(at))
    return when (civilDay(at, time.timeZone) - civilDay(now, time.timeZone)) {
        0L -> hour
        1L -> "amanhã às $hour"
        else -> "${dayName(at, now, time.timeZone)} às $hour"
    }
}

/**
 * In a notification, which may still be there after midnight: another day always goes by its name, never "amanhã" or "ontem".
 * [always]: today does too, in one that stays past the time it speaks of.
 */
internal fun noticeMoment(at: Long, now: Long, time: DateFormat, always: Boolean = false): String {
    val hour = time.format(Date(at))
    return if (!always && civilDay(at, time.timeZone) == civilDay(now, time.timeZone)) hour else "${dayName(at, now, time.timeZone)} às $hour"
}

/** After "Volta" or "Toca": "às 18:30" or, of another day, "amanhã às 07:00". [notice]: as in [noticeMoment]. */
internal fun returnMoment(at: Long, now: Long, time: DateFormat, notice: Boolean = false) =
    if (civilDay(at, time.timeZone) == civilDay(now, time.timeZone)) "às ${time.format(Date(at))}" else if (notice) noticeMoment(at, now, time) else screenMoment(at, now, time)

/** "Água", "Água e Pão", "Água, Pão e Café". */
internal fun listed(names: List<String>) = names.dropLast(1).joinToString(", ").ifEmpty { null }?.let { "$it e " }.orEmpty() + names.last()

/** The notification that stays while "Não perturbe" is on: until when. */
internal fun quietTitle(until: Long, now: Long, time: DateFormat) =
    if (until == 0L) "Não perturbe ligado" else "Não perturbe até ${noticeMoment(until, now, time)}"

/** And what is in silence, after how many it already [kept]. */
internal fun quietText(quiet: Quiet, kept: Int): String {
    val chosen = listOfNotNull("avulsos".takeIf { quiet.standalone }, (if (quiet.except.isEmpty()) "agendas" else "algumas agendas").takeIf { quiet.agendas },
        (if (quiet.domo.size == domoKinds.size) "esteira" else "parte da esteira").takeIf { quiet.domo.isNotEmpty() })
    val silence = if (quiet.everything) "Tudo em silêncio" else "Em silêncio: ${listed(chosen)}"
    return if (kept == 0) silence else "$kept ${if (kept == 1) "guardado" else "guardados"} · $silence"
}

/** What the notification of an event adds of the alarms on its buttons that will not ring at their time. */
internal fun silentChoices(choices: List<QuickChoice>, time: DateFormat): String {
    val silent = choices.filter { it.silent }
    return if (silent.isEmpty()) "" else " · ${if (silent.size == 1) "despertador" else "despertadores"} das ${listed(silent.map { time.format(Date(it.at)) })} em Não perturbe"
}

/** The notification of an alarm that "Não perturbe" keeps, always with the day: it may stay there for more than one. */
internal fun keptText(at: Long, now: Long, time: DateFormat) = "Era para tocar ${noticeMoment(at, now, time, always = true)}"

/** "10 min", "1 h", "1 h 30 min", "1 dia 12 h". */
internal fun snoozeLength(minutes: Int): String {
    val (days, hours, left) = Triple(minutes / 1440, minutes / 60 % 24, minutes % 60)
    return listOfNotNull("$days ${if (days == 1) "dia" else "dias"}".takeIf { days > 0 }, "$hours h".takeIf { hours > 0 }, "$left min".takeIf { left > 0 }).joinToString(" ")
}

/**
 * What the alarm screen says for 2 seconds after the user handles the last alarm of the queue:
 * a headline with the result ("Volta às 07:20" or "Desativado") and a line with the alarm's name.
 */
internal fun closingMessage(title: String, snooze: Boolean, finished: AlarmFinish?, moment: (Long) -> String): Pair<String, String> {
    val name = title.ifBlank { "Despertador" }
    val delayed = finished?.snoozed
    return when {
        !snooze -> "Desativado" to name
        delayed != null -> "Volta ${moment(delayed.getLong("at"))}" to name
        else -> "Soneca não agendada" to "$name · pausado nesse horário ou alterado no Life"
    }
}

/**
 * What happened to one alarm of the queue, for the list the user confirms. [undo]: the time of the ring turned off on the list itself.
 * [key]: one row for each alarm, and another for each of its next rings turned off there, so that it hides nothing of the alarm.
 */
internal data class TurnOutcome(val source: String, val title: String, val snoozed: Boolean, val at: Long, val undo: Long? = null, val key: String = source)

/** One alarm of the list the user confirms. [returnsAt]: when a snoozed one rings again; none if its pause ended it. */
internal data class SummaryRow(val source: String, val title: String, val snoozed: Boolean, val returnsAt: Long?, val outcome: TurnOutcome)

/**
 * The list shown after the whole queue snoozed at once, which waits for the user's OK: the snoozed alarms first, by return
 * time, then the dismissed ones. An alarm that rang again before the OK appears once, with its latest outcome. [returns] has
 * the time each snoozed alarm rings again, read only now: a later snooze or a change on the list moves them.
 */
internal fun summaryRows(outcomes: List<TurnOutcome>, returns: Map<String, Long>): List<SummaryRow> =
    outcomes.associateBy { it.key }.values.map {
        SummaryRow(it.source, it.title.ifBlank { "Despertador" }, it.snoozed, returns[it.source]?.takeIf { _ -> it.snoozed }, it)
    }.sortedWith(compareBy({ !it.snoozed }, { it.returnsAt ?: Long.MAX_VALUE }, { it.title }))

/** The snoozed rows, already in order, by the minute they return: those that ring together again. Without a time, the ones that do not return. */
internal fun summaryGroups(rows: List<SummaryRow>): List<Pair<Long?, List<SummaryRow>>> =
    rows.filter { it.snoozed }.groupBy { row -> row.returnsAt?.let { it - it % 60_000L } }.toList()
