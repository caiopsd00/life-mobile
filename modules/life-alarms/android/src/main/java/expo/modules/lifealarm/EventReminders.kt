package expo.modules.lifealarm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.util.Date

internal const val QUICK_ALARM = "life.alarm.QUICK_ALARM"

/** Agenda notifications, with one-tap buttons that create an alarm 1 hour and 30 minutes before the event. */
internal object EventReminders {
    /** An event entered the group: brings back, in silence, the others still ahead whose notification was closed. */
    fun complete(context: Context, entered: List<JSONObject>) {
        val posted = AlarmQueue.notify(context).activeNotifications.map { it.tag }.toHashSet()
        entered.mapTo(posted) { it.getString("id") }
        for (job in AlarmQueue.noticedEvents(context, entered)) if (job.getString("id") !in posted) post(context, job, quiet = true)
    }

    fun post(context: Context, job: JSONObject, quiet: Boolean = false) {
        val timeFormat = android.text.format.DateFormat.getTimeFormat(context)
        val dateFormat = android.text.format.DateFormat.getMediumDateFormat(context)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmQueue.channel(context, REMINDER))
            else Notification.Builder(context).apply { if (!quiet) setDefaults(Notification.DEFAULT_ALL) }
        val reminder = job.optJSONObject("reminder")
        reminder?.optString("calendar")?.takeIf { it.isNotBlank() }?.let { builder.setSubText(it) }
        builder.setShowWhen(false).setCategory(Notification.CATEGORY_EVENT)
        val when_ = reminder?.let { agendaReminderText(it, Date(), timeFormat, dateFormat) } ?: "Compromisso da agenda"
        val start = reminder?.optLong("start", 0L) ?: 0L
        val offered = job.optJSONObject("quickAlarm") != null && start > 0L && reminder?.has("allDay") != true
        val choices = if (offered) AlarmQueue.quickChoices(context, start) else emptyList()
        builder.setStyle(Notification.BigTextStyle().bigText(when_))
        for (choice in choices) {
            val label = if (choice.exists) "✓ ${timeFormat.format(Date(choice.at))}"
                else if (choice.minutes == 60) "⏰ 1 h antes" else "⏰ ${choice.minutes} min antes"
            builder.addAction(Notification.Action.Builder(null, label, action(context, job, choice)).build())
        }
        val notification = NoticeGroups.join(context, builder, NoticeGroup.EVENTS, start, quiet).setSmallIcon(R.drawable.life_notification)
            .setContentTitle(job.optString("title").ifBlank { "Lembrete" })
            .setContentText(when_).setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setContentIntent(AlarmQueue.launch(context)).build()
        AlarmQueue.notify(context).notify(job.optString("id"), 1, notification)
    }

    /** A tap on a button. One that already exists only redraws the notification, without changing anything. */
    fun create(context: Context, intent: Intent) {
        val job = JSONObject(intent.getStringExtra("job") ?: return)
        val start = job.optJSONObject("reminder")?.optLong("start", 0L) ?: 0L
        if (start > 0L) AlarmQueue.addQuickAlarm(context, job, start, intent.getIntExtra("minutes", 0))
        // The event may have passed while the notification stayed: do not bring it back as new.
        if (start > System.currentTimeMillis()) {
            post(context, job, quiet = true)
            NoticeGroups.sync(context)
        }
    }

    private fun action(context: Context, job: JSONObject, choice: QuickChoice): PendingIntent {
        val intent = Intent(context, AlarmReceiver::class.java).setAction(QUICK_ALARM)
            // PendingIntent identity ignores extras: bind each button to its event and lead.
            .setData(Uri.Builder().scheme("life-alarm").authority("quick").appendPath(job.optString("id")).appendPath(choice.minutes.toString()).build())
            // A "✓" button never creates, even if the alarm was deleted in the app after the notification was drawn.
            .putExtra("job", job.toString()).putExtra("minutes", if (choice.exists) 0 else choice.minutes)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
}
