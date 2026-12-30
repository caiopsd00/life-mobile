package expo.modules.lifealarm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.format.DateFormat
import android.util.Log
import org.json.JSONObject
import java.util.Date

internal const val QUICK_ALARM = "life.alarm.QUICK_ALARM"

/**
 * Agenda notifications. The buttons show the event's two alarms closest to its start and, while it has fewer, offer one
 * tap to create an alarm 1 hour or 30 minutes before.
 */
internal object EventReminders {
    private const val ID = 1
    /** The event as its notification shows it, kept in the notification. */
    private const val JOB = "life.event"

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
        val until = eventNoticeEnd(job)
        if (until != null && until <= System.currentTimeMillis()) return remove(context, listOf(eventTag(job)))
        val timeFormat = DateFormat.getTimeFormat(context)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.channel(context, REMINDER))
            else Notification.Builder(context).apply { if (!quiet) setDefaults(Notification.DEFAULT_ALL) }
        val reminder = job.optJSONObject("reminder")
        reminder?.optString("calendar")?.takeIf { it.isNotBlank() }?.let { builder.setSubText(it) }
        builder.setShowWhen(false).setCategory(Notification.CATEGORY_EVENT)
        val start = reminder?.optLong("start", 0L) ?: 0L
        val choices = choices(context, job)
        val when_ = text(context, job, choices)
        builder.setStyle(Notification.BigTextStyle().bigText(when_))
        for (choice in choices) {
            val label = if (choice.exists) "✓ ${timeFormat.format(Date(choice.at))}"
                else if (choice.minutes == 60) "⏰ 1 h antes" else "⏰ ${choice.minutes} min antes"
            builder.addAction(Notification.Action.Builder(null, label, action(context, job, choice)).build())
        }
        val notification = NoticeGroups.join(context, builder, NoticeGroup.EVENTS, start, quiet, until = until).setSmallIcon(R.drawable.life_notification)
            .setContentTitle(job.optString("title").ifBlank { "Lembrete" })
            .setContentText(when_).setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setContentIntent(AlarmSystem.launch(context))
            .addExtras(Bundle().apply { if (reminder != null) putString(JOB, job.toString()) }).build()
        AlarmSystem.notify(context).notify(eventTag(job), ID, notification)
    }

    private fun choices(context: Context, job: JSONObject): List<QuickChoice> {
        val reminder = job.optJSONObject("reminder") ?: return emptyList()
        val start = reminder.optLong("start", 0L)
        val offered = job.optJSONObject("quickAlarm") != null && start > 0L && !reminder.has("allDay")
        return if (offered) AlarmQueue.quickChoices(context, job, start) else emptyList()
    }

    private fun text(context: Context, job: JSONObject, choices: List<QuickChoice>): String {
        val time = DateFormat.getTimeFormat(context)
        return (job.optJSONObject("reminder")?.let { agendaReminderText(it, Date(), time, DateFormat.getMediumDateFormat(context)) } ?: "Compromisso da agenda") +
            silentChoices(choices, time)
    }

    /** With "Não perturbe" turned on, changed or off, the ones on screen say, in silence, which of their alarms it keeps now. */
    fun follow(context: Context) {
        try {
            val changed = AlarmSystem.notify(context).activeNotifications.map { it.notification.extras }.mapNotNull { shown ->
                shown.getString(JOB)?.let(::JSONObject)?.takeIf { text(context, it, choices(context, it)) != shown.getCharSequence(Notification.EXTRA_TEXT)?.toString() }
            }
            for (job in changed) post(context, job, quiet = true)
            if (changed.isNotEmpty()) NoticeGroups.sync(context)
        } catch (error: RuntimeException) {
            // A blocked notification must not interrupt the native ringing queue.
            Log.w(LOG_TAG, "Não foi possível atualizar os lembretes com o Não perturbe.", error)
        }
    }

    /** The event notifications on screen, for the app to say which ones no longer match the agenda. */
    fun shown(context: Context): List<EventNotice> = AlarmSystem.notify(context).activeNotifications.mapNotNull { eventNotice(it.tag) }

    /**
     * The events of the notifications on screen as they are now, from the app, each by the `tag` of its notification: another
     * name, agenda or end takes the place of the one shown, in silence, and so does the occurrence that left its series.
     */
    fun update(context: Context, events: List<JSONObject>) {
        val shown = AlarmSystem.notify(context).activeNotifications.associate { it.tag to it.notification.extras.getString(JOB) }
        val changed = HashMap<String, JSONObject>()
        for (event in events) {
            val tag = event.getString("tag")
            // Without its texts yet, it is completed by itself.
            val job = eventNow(JSONObject(shown[tag] ?: continue), event) ?: continue
            changed[tag] = job
            post(context, job, quiet = true)
            if (eventTag(job) != tag) remove(context, listOf(tag))
        }
        if (changed.isEmpty()) return
        AlarmQueue.updateEvents(context, changed)
        NoticeGroups.sync(context)
    }

    fun remove(context: Context, tags: List<String>) = NoticeGroups.cancel(context, tags.filter { eventNotice(it) != null }, ID)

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
