package expo.modules.lifealarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

internal const val DISMISS_UPCOMING = "life.alarm.DISMISS_UPCOMING"
internal const val DISMISS_SNOOZE = "life.alarm.DISMISS_SNOOZE"
internal const val EXTEND_SNOOZE = "life.alarm.EXTEND_SNOOZE"
internal const val POSTPONE_ALARM = "life.alarm.POSTPONE"

internal object AlarmNotices {
    private const val PREFIX = "life-alarm-notice:"
    private const val ID = 1
    private const val SNOOZE_CHANNEL = "life_alarm_snooze"

    private fun tag(id: String, at: Long, snoozed: Boolean) = "$PREFIX$snoozed:$id:$at"

    private fun dismissAction(context: Context, id: String, at: Long, snoozed: Boolean): PendingIntent {
        val action = if (snoozed) DISMISS_SNOOZE else DISMISS_UPCOMING
        val intent = Intent(context, AlarmReceiver::class.java).setAction(action)
            // PendingIntent ignores extras for equality. Bind each button to a single turn.
            .setData(Uri.Builder().scheme("life-alarm").authority("notice").appendPath(id).appendPath(at.toString()).build())
            .putExtra("id", id).putExtra("at", at)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    /** "+30 min" and "+60 min": all waiting snoozes return later, together, without opening the app. */
    private fun extendAction(context: Context, minutes: Int): PendingIntent {
        val intent = Intent(context, AlarmReceiver::class.java).setAction(EXTEND_SNOOZE)
            .setData(Uri.Builder().scheme("life-alarm").authority("extend").appendPath(minutes.toString()).build())
            .putExtra("minutes", minutes)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    /** "+1 h" and "+3 h": only this occurrence of the alarm rings later, counted from its own time. */
    private fun postponeAction(context: Context, job: JSONObject, hours: Int): PendingIntent {
        val source = job.getString("source")
        val at = job.getLong("at")
        val intent = Intent(context, AlarmReceiver::class.java).setAction(POSTPONE_ALARM)
            .setData(Uri.Builder().scheme("life-alarm").authority("postpone").appendPath(source).appendPath(at.toString())
                .appendPath(hours.toString()).build())
            .putExtra("source", source).putExtra("at", at).putExtra("minutes", hours * 60)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    fun show(context: Context, job: JSONObject, title: String, snoozed: Boolean) {
        val at = job.getLong("at")
        val remaining = at - System.currentTimeMillis()
        val manager = AlarmQueue.notify(context)
        if (remaining <= 0 || !manager.areNotificationsEnabled()) return
        val id = job.getString("id")
        val time = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(at))
        val postponed = job.has(POSTPONED)
        val text = if (postponed) "Adiado para $time" else if (snoozed) "Em soneca até $time" else "Próximo despertador · $time"
        try {
            @Suppress("DEPRECATION")
            val builder = if (Build.VERSION.SDK_INT >= 26) {
                val channel = if (snoozed) {
                    if (manager.getNotificationChannel(SNOOZE_CHANNEL) == null) {
                        manager.createNotificationChannel(NotificationChannel(SNOOZE_CHANNEL, "Alarmes em soneca", NotificationManager.IMPORTANCE_LOW))
                    }
                    SNOOZE_CHANNEL
                } else AlarmQueue.channel(context, REMINDER)
                Notification.Builder(context, channel).setTimeoutAfter(remaining)
            } else Notification.Builder(context).apply { if (!snoozed) setDefaults(Notification.DEFAULT_ALL) }
            val notification = NoticeGroups.join(context, builder, if (snoozed) NoticeGroup.SNOOZED else NoticeGroup.UPCOMING)
                .setSmallIcon(R.drawable.life_notification)
                .setLargeIcon(Icon.createWithResource(context, context.applicationInfo.icon))
                .setContentTitle(title.ifBlank { "Despertador" }).setContentText(text)
                .setStyle(Notification.BigTextStyle().bigText(text))
                .setCategory(if (snoozed) Notification.CATEGORY_ALARM else Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setOnlyAlertOnce(true)
                .setContentIntent(OpenedAlarm.launch(context, job.getString("source"), tag(id, at, snoozed)))
                .apply {
                    if (!snoozed || postponed) for (hours in listOf(1, 3)) {
                        addAction(Notification.Action.Builder(null, "+$hours h", postponeAction(context, job, hours)).build())
                    } else for (minutes in listOf(30, 60)) {
                        addAction(Notification.Action.Builder(null, "+$minutes min", extendAction(context, minutes)).build())
                    }
                }
                .addAction(Notification.Action.Builder(null, if (snoozed && !postponed) "Desativar" else "Dispensar",
                    dismissAction(context, id, at, snoozed)).build())
                .build()
            manager.notify(tag(id, at, snoozed), ID, notification)
            NoticeGroups.sync(context)
        } catch (error: RuntimeException) {
            // A blocked notification must not interrupt the native ringing queue.
            Log.w(LOG_TAG, "Não foi possível mostrar o aviso do despertador.", error)
        }
    }

    fun cancel(context: Context, id: String, at: Long, snoozed: Boolean) {
        AlarmQueue.notify(context).cancel(tag(id, at, snoozed), ID)
        NoticeGroups.sync(context)
    }

    fun reconcile(context: Context, state: AlarmTurns) {
        val manager = AlarmQueue.notify(context)
        val posted = manager.activeNotifications.filter { it.tag?.startsWith(PREFIX) == true }
        if (posted.isEmpty()) return NoticeGroups.sync(context)
        val now = System.currentTimeMillis()
        val valid = state.jobs.asSequence()
            .filter { it.optString("mode") == ALARM && !it.optBoolean(AWAITING) && it.getLong("at") > now }
            .map { tag(it.getString("id"), it.getLong("at"), it.optBoolean("snoozed")) }.toHashSet()
        for (notice in posted) if (notice.tag !in valid) manager.cancel(notice.tag, notice.id)
        NoticeGroups.sync(context)
    }
}
