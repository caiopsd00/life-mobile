package expo.modules.lifealarm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.text.format.DateFormat
import android.util.Log
import org.json.JSONObject

/** A moment of "Não perturbe" at which nothing rings, or its notification was swiped away: all of it is brought up to now. */
internal const val QUIET_TURN = "life.quiet.TURN"
internal const val QUIET_OFF = "life.quiet.OFF"
/** "Dispensar" on the notification of an alarm it keeps, which then does not ring at its end. */
internal const val QUIET_DISMISS = "life.quiet.DISMISS"

/**
 * "Não perturbe" in the notifications, always without a sound: one that stays while it is on, and one for each alarm it keeps, which
 * swiped away still rings at its end.
 */
internal object QuietNotices {
    private const val TAG = "life-quiet"
    private const val KEPT_PREFIX = "life-alarm-quiet:"
    private const val ID = 1

    /** Android sends it at the time armed for it, and when the user swipes away the one that stays. */
    fun turn(context: Context): PendingIntent = PendingIntent.getBroadcast(context, 55,
        Intent(context, AlarmReceiver::class.java).setAction(QUIET_TURN), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun tag(job: JSONObject) = KEPT_PREFIX + job.getString("source")

    /** Shows it as it is now, only what changed. [kept]: with their titles. Tells if any of these came out for the first time. */
    fun follow(context: Context, quiet: Quiet?, kept: List<JSONObject>): Boolean {
        try {
            val posted = NoticeGroups.posted(context).filter { it.tag == TAG || it.tag?.startsWith(KEPT_PREFIX) == true }
                .associate { it.tag to it.notification.extras.run { getCharSequence(Notification.EXTRA_TITLE)?.toString() to getCharSequence(Notification.EXTRA_TEXT)?.toString() } }
            val gone = posted.keys - kept.map(::tag).toSet() - setOfNotNull(TAG.takeIf { quiet != null })
            if (gone.isNotEmpty()) NoticeGroups.cancel(context, gone, ID)
            if (quiet == null || !AlarmSystem.notify(context).areNotificationsEnabled()) return false
            val now = System.currentTimeMillis()
            val time = DateFormat.getTimeFormat(context)
            val says = quietTitle(quiet.until, now, time) to quietText(quiet, kept.size)
            if (posted[TAG] != says) post(context, says)
            val fresh = kept.filterNot { it.optBoolean(KEPT_SHOWN) }
            val changed = kept.filter { job -> posted[tag(job)]?.let { it != noticeTitle(job) to keptText(job.getLong("at"), now, time) } ?: (job in fresh) }
            for (job in changed) post(context, job, keptText(job.getLong("at"), now, time))
            if (changed.isNotEmpty()) NoticeGroups.sync(context)
            return fresh.isNotEmpty()
        } catch (error: RuntimeException) {
            // A blocked notification must not interrupt the native ringing queue.
            Log.w(LOG_TAG, "Não foi possível mostrar os avisos do Não perturbe.", error)
            return false
        }
    }

    private fun builder(context: Context, title: String, text: String): Notification.Builder {
        AlarmSystem.ensureChannels(context)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.QUIET_CHANNEL) else Notification.Builder(context)
        return builder.setSmallIcon(R.drawable.life_notification).setContentTitle(title).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
    }

    /** The one that stays: a forgotten "Não perturbe" is an alarm that does not ring. */
    private fun post(context: Context, says: Pair<String, String>) {
        val off = PendingIntent.getBroadcast(context, 0, Intent(context, AlarmReceiver::class.java).setAction(QUIET_OFF), PendingIntent.FLAG_IMMUTABLE)
        AlarmSystem.notify(context).notify(TAG, ID, builder(context, says.first, says.second)
            .setCategory(Notification.CATEGORY_STATUS).setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setGroup(TAG)
            .setContentIntent(OpenedAlarm.launch(context, OpenedAlarm.QUIET, TAG)).setDeleteIntent(turn(context))
            .addAction(Notification.Action.Builder(null, "Desligar", off).build())
            .build())
    }

    private fun post(context: Context, job: JSONObject, text: String) {
        val (source, at) = job.getString("source") to job.getLong("at")
        val tag = tag(job)
        // The panel's alarm is only solved there.
        val case = if (domoAlarm(job)) OpenedAlarm.launch(context, OpenedAlarm.placeOf(job), tag) else null
        val (label, action) = if (case != null) (if (domoList(job)) "Abrir preços" else "Abrir caso") to case
            else "Dispensar" to PendingIntent.getBroadcast(context, 0, Intent(context, AlarmReceiver::class.java).setAction(QUIET_DISMISS)
                // PendingIntent ignores extras for equality. Bind each button to a single turn.
                .setData(Uri.Builder().scheme("life-alarm").authority("quiet").appendPath(source).appendPath(at.toString()).build())
                .putExtra("source", source).putExtra("at", at), PendingIntent.FLAG_IMMUTABLE)
        AlarmSystem.notify(context).notify(tag, ID, NoticeGroups.join(context, builder(context, noticeTitle(job), text), NoticeGroup.QUIET, at, quiet = true, originalTime(job))
            .setLargeIcon(Icon.createWithResource(context, context.applicationInfo.icon))
            .setCategory(Notification.CATEGORY_REMINDER).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(case ?: OpenedAlarm.launch(context, source, tag))
            .addAction(Notification.Action.Builder(null, label, action).build())
            .build())
    }
}
