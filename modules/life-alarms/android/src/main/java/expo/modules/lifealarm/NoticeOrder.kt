package expo.modules.lifealarm

/** How far ahead the notifications reach; the list's buttons have no limit. */
internal const val UPCOMING_WINDOW = 2 * 60 * 60_000L
/** How far ahead the first group of alarms reaches. */
internal const val NEAR_WINDOW = 30 * 60_000L

/**
 * The Life's notifications in four bundles that never mix, from the top down: the alarms that ring within 30 minutes,
 * those after that up to 2 hours, the ones "Não perturbe" keeps, and the agenda events. A snooze or a postponed alarm counts by its new time.
 */
internal enum class NoticeGroup(val key: String, val title: String) {
    NEAR("life.group.near", "Próximos 30 minutos"),
    LATER("life.group.later", "De 30 minutos a 2 horas"),
    QUIET("life.group.quiet", "Guardados pelo Não perturbe"),
    EVENTS("life.group.events", "Eventos");

    /**
     * The newest time a notification of this group may have. Android puts on top the group with the newest one, its summary
     * included, so each group stays behind all of the one above it.
     */
    fun newest(now: Long) = now - ordinal * GROUP_GAP
}
private const val GROUP_GAP = 1_000L

internal fun alarmGroup(at: Long, now: Long) = if (at - now <= NEAR_WINDOW) NoticeGroup.NEAR else NoticeGroup.LATER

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

/** How long a notification that leaves at [until] has on screen, also when it is posted again. */
internal fun noticeLeft(until: Long, now: Long): Long = (until - now).coerceAtLeast(1)

/** The time of a new notification that goes below the ones of its group with a nearer ring or event, whose times are [nearer]. */
internal fun noticeTime(nearer: List<Long>, now: Long): Long =
    nearer.minOrNull()?.let { minOf(it - 1, now) }?.takeIf { it >= now - NOTICE_RECENT } ?: now
private const val NOTICE_RECENT = 12 * 60 * 60_000L
