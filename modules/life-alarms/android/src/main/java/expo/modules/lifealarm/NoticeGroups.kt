package expo.modules.lifealarm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

internal const val NOTICE_CLEANUP = "life.notice.CLEANUP"

/**
 * The Life's notifications in three bundles that never mix: agenda events, upcoming alarms and snoozed alarms.
 * Android bundles an app's loose notifications into a single group, so each one names its group, and every group
 * with notifications has its own summary; an empty group loses its summary.
 */
internal enum class NoticeGroup(val key: String, val title: String) {
    EVENTS("life.group.events", "Eventos"),
    UPCOMING("life.group.upcoming", "Próximos despertadores"),
    SNOOZED("life.group.snoozed", "Despertadores em soneca"),
}

internal object NoticeGroups {
    private const val SUMMARY_TAG = "life-group-summary:"
    private const val SUMMARY_ID = 2

    /** Puts a notification in its group; dismissing it lets the group drop its summary once empty. */
    fun join(context: Context, builder: Notification.Builder, group: NoticeGroup): Notification.Builder =
        builder.setGroup(group.key).setDeleteIntent(cleanup(context))

    private fun cleanup(context: Context): PendingIntent = PendingIntent.getBroadcast(context, 53,
        Intent(context, AlarmReceiver::class.java).setAction(NOTICE_CLEANUP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    /** Shows one summary for each group that has notifications and removes the summary of a group left empty. */
    @Synchronized fun sync(context: Context) {
        val manager = AlarmQueue.notify(context)
        try {
            val posted = manager.activeNotifications
            for (group in NoticeGroup.entries) {
                val children = posted.filter { it.notification.group == group.key && (it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0 }
                val tag = SUMMARY_TAG + group.key
                if (children.isEmpty()) {
                    manager.cancel(tag, SUMMARY_ID)
                    continue
                }
                @Suppress("DEPRECATION")
                val builder = if (Build.VERSION.SDK_INT >= 26) {
                    Notification.Builder(context, children.first().notification.channelId)
                        .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
                } else Notification.Builder(context)
                val count = if (children.size == 1) "1 aviso" else "${children.size} avisos"
                val summary = builder.setSmallIcon(R.drawable.life_notification)
                    .setContentTitle(group.title).setContentText(count).setSubText(group.title)
                    .setGroup(group.key).setGroupSummary(true).setOnlyAlertOnce(true).setAutoCancel(true)
                    .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(AlarmQueue.launch(context))
                    .build()
                manager.notify(tag, SUMMARY_ID, summary)
            }
        } catch (error: RuntimeException) {
            Log.w(LOG_TAG, "Não foi possível organizar os grupos de avisos.", error)
        }
    }
}
