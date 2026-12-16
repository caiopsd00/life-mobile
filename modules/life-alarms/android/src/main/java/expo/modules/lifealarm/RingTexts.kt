package expo.modules.lifealarm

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
