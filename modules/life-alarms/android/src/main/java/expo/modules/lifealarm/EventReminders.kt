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

/**
 * Agenda notifications. The buttons show the event's two alarms closest to its start and, while it has fewer, offer one
 * tap to create an alarm 1 hour or 30 minutes before.
 */
internal object EventReminders {
    private const val ID = 1

    /**
     * Brings back, in silence, every event already notified and still ahead whose notification is gone. Only after an
     * installation or a sign-in: a new reminder comes alone, so the ones the user closed stay closed.
     */
    fun restore(context: Context) {
        val posted = AlarmSystem.notify(context).activeNotifications.map { it.tag }.toHashSet()
        for (job in AlarmQueue.noticedEvents(context)) if (eventTag(job) !in posted) post(context, job, quiet = true)
        NoticeGroups.sync(context)
    }

    fun post(context: Context, job: JSONObject, quiet: Boolean = false) {
        val timeFormat = android.text.format.DateFormat.getTimeFormat(context)
        val dateFormat = android.text.format.DateFormat.getMediumDateFormat(context)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.channel(context, REMINDER))
            else Notification.Builder(context).apply { if (!quiet) setDefaults(Notification.DEFAULT_ALL) }
        val reminder = job.optJSONObject("reminder")
        reminder?.optString("calendar")?.takeIf { it.isNotBlank() }?.let { builder.setSubText(it) }
        builder.setShowWhen(false).setCategory(Notification.CATEGORY_EVENT)
        val when_ = reminder?.let { agendaReminderText(it, Date(), timeFormat, dateFormat) } ?: "Compromisso da agenda"
        val start = reminder?.optLong("start", 0L) ?: 0L
        val offered = job.optJSONObject("quickAlarm") != null && start > 0L && reminder?.has("allDay") != true
        val choices = if (offered) AlarmQueue.quickChoices(context, job, start) else emptyList()
        builder.setStyle(Notification.BigTextStyle().bigText(when_))
        for (choice in choices) {
            val label = if (choice.exists) "✓ ${timeFormat.format(Date(choice.at))}"
                else if (choice.minutes == 60) "⏰ 1 h antes" else "⏰ ${choice.minutes} min antes"
            builder.addAction(Notification.Action.Builder(null, label, action(context, job, choice)).build())
        }
        val notification = NoticeGroups.join(context, builder, NoticeGroup.EVENTS, start, quiet).setSmallIcon(R.drawable.life_notification)
            .setContentTitle(job.optString("title").ifBlank { "Lembrete" })
            .setContentText(when_).setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setContentIntent(AlarmSystem.launch(context)).build()
        AlarmSystem.notify(context).notify(eventTag(job), ID, notification)
    }

    /** The event notifications on screen, for the app to say which ones no longer match the agenda. */
    fun shown(context: Context): List<EventNotice> = AlarmSystem.notify(context).activeNotifications.mapNotNull { eventNotice(it.tag) }

    fun remove(context: Context, tags: List<String>) {
        for (tag in tags) if (eventNotice(tag) != null) AlarmSystem.notify(context).cancel(tag, ID)
        NoticeGroups.sync(context)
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
