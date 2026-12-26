package expo.modules.lifealarm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import android.util.Log

internal const val NOTICE_CLEANUP = "life.notice.CLEANUP"

/**
 * Android bundles an app's loose notifications into a single group, so each one names its group, and every group with
 * notifications has its own summary; an empty group loses its summary.
 */
internal object NoticeGroups {
    private const val SUMMARY_TAG = "life-group-summary:"
    private const val SUMMARY_ID = 2
    /** Far more than Android takes to remove a notification from the screen. */
    private const val LEAVING = 60_000L
    /** When a notification leaves the screen by itself, kept in it. */
    private const val UNTIL = "life.until"
    /** When each notification was canceled: Android still lists it for a moment, and its group would look occupied. */
    private val canceled = HashMap<String, Long>()

    /** The app's notifications, without the ones canceled and not posted again since. */
    @Synchronized fun posted(context: Context): List<StatusBarNotification> =
        AlarmSystem.notify(context).activeNotifications.filter { it.postTime > (canceled[it.tag ?: ""] ?: 0L) }

    /** Takes these notifications off the screen, and the summary of a group left empty. */
    @Synchronized fun cancel(context: Context, tags: Collection<String>, id: Int) {
        val now = System.currentTimeMillis()
        canceled.values.removeAll { it !in now - LEAVING..now }
        for (tag in tags) {
            canceled[tag] = now
            AlarmSystem.notify(context).cancel(tag, id)
        }
        sync(context)
    }

    /**
     * Puts a notification in its group, ordered by its time [at] and, at the same time, by the [original] one; dismissing it lets the group drop its summary once empty.
     * A [quiet] one only completes the group: it makes no sound. [until]: when it leaves the screen by itself.
     */
    fun join(context: Context, builder: Notification.Builder, group: NoticeGroup, at: Long, quiet: Boolean, original: Long = at, until: Long? = null): Notification.Builder {
        if (until != null && Build.VERSION.SDK_INT >= 26) {
            builder.setTimeoutAfter(noticeLeft(until, System.currentTimeMillis())).addExtras(Bundle().apply { putLong(UNTIL, until) })
        }
        if (quiet && Build.VERSION.SDK_INT >= 26) builder.setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        // The text already shows the time of the ring or the event; the notification time only orders the group (see sync).
        val key = listOf(at, original).joinToString(":") { it.toString().padStart(15, '0') }
        // Without the list of notifications this one still goes out; sync then puts the group in order.
        val nearer = runCatching { posted(context).map { it.notification } }.getOrDefault(emptyList())
            .filter { it.group == group.key && (it.flags and Notification.FLAG_GROUP_SUMMARY) == 0 && (it.sortKey ?: "") < key }
        builder.setWhen(noticeTime(nearer.map { it.`when` }, group.newest(System.currentTimeMillis()))).setShowWhen(false)
        return builder.setGroup(group.key).setSortKey(key).setOnlyAlertOnce(quiet)
            .setDeleteIntent(cleanup(context))
    }

    private fun cleanup(context: Context): PendingIntent = PendingIntent.getBroadcast(context, 53,
        Intent(context, AlarmReceiver::class.java).setAction(NOTICE_CLEANUP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    /**
     * Shows one summary for each group that has notifications and removes the summary of a group left empty. Each group
     * lists the nearest ring or event first: a notification out of place is posted again, in silence, with another time.
     */
    @Synchronized fun sync(context: Context) {
        val manager = AlarmSystem.notify(context)
        // The same moment for every group: each one takes some milliseconds to go out, and a later one would be the newest.
        val now = System.currentTimeMillis()
        try {
            val posted = posted(context)
            for (group in NoticeGroup.entries) {
                val children = posted.filter { it.notification.group == group.key && (it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0 }
                val tag = SUMMARY_TAG + group.key
                if (children.isEmpty()) {
                    manager.cancel(tag, SUMMARY_ID)
                    continue
                }
                val ordered = children.sortedWith(compareBy<StatusBarNotification> { it.notification.sortKey ?: "" }.thenByDescending { it.notification.`when` })
                for ((index, time) in noticeRankTimes(ordered.map { it.notification.`when` }, group.newest(now))) {
                    val child = ordered[index]
                    val again = Notification.Builder.recoverBuilder(context, child.notification).setWhen(time).setShowWhen(false).setOnlyAlertOnce(true)
                    // Android counts the time on screen from here again, and the notice would outlive its alarm or its event.
                    val until = child.notification.extras.getLong(UNTIL)
                    if (Build.VERSION.SDK_INT >= 26 && until > 0L) again.setTimeoutAfter(noticeLeft(until, System.currentTimeMillis()))
                    manager.notify(child.tag, child.id, again.build())
                }
                @Suppress("DEPRECATION")
                val builder = if (Build.VERSION.SDK_INT >= 26) {
                    Notification.Builder(context, children.first().notification.channelId)
                        .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
                } else Notification.Builder(context)
                val summary = builder.setWhen(group.newest(now)).setShowWhen(false)
                    .setSmallIcon(R.drawable.life_notification)
                    .setContentTitle(group.title).setSubText(group.title)
                    .setGroup(group.key).setGroupSummary(true).setOnlyAlertOnce(true).setAutoCancel(true)
                    .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(AlarmSystem.launch(context))
                    .build()
                manager.notify(tag, SUMMARY_ID, summary)
            }
        } catch (error: RuntimeException) {
            Log.w(LOG_TAG, "Não foi possível organizar os grupos de avisos.", error)
        }
    }
}
