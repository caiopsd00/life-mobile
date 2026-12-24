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
import java.util.Date

internal const val DISMISS_UPCOMING = "life.alarm.DISMISS_UPCOMING"
internal const val DISMISS_SNOOZE = "life.alarm.DISMISS_SNOOZE"
internal const val EXTEND_SNOOZE = "life.alarm.EXTEND_SNOOZE"
internal const val POSTPONE_ALARM = "life.alarm.POSTPONE"

internal object AlarmNotices {
    private const val PREFIX = "life-alarm-notice:"
    private const val ID = 1
    /** Snoozes once had their own silent channel, which Android lists below the others. */
    private const val OLD_SNOOZE_CHANNEL = "life_alarm_snooze"
    /** The notice left by the ringing notification's "Soneca All": the whole queue's return, with longer snoozes. */
    private const val QUEUE_TAG = "life-alarm-queue"
    private const val QUEUE_AT = "life.queueAt"
    private const val QUEUE_SOURCES = "life.queueSources"

    private fun tag(id: String, at: Long, snoozed: Boolean) = "$PREFIX$snoozed:$id:$at"

    private fun dismissAction(context: Context, id: String, at: Long, snoozed: Boolean): PendingIntent {
        val action = if (snoozed) DISMISS_SNOOZE else DISMISS_UPCOMING
        val intent = Intent(context, AlarmReceiver::class.java).setAction(action)
            // PendingIntent ignores extras for equality. Bind each button to a single turn.
            .setData(Uri.Builder().scheme("life-alarm").authority("notice").appendPath(id).appendPath(at.toString()).build())
            .putExtra("id", id).putExtra("at", at)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    /** "+30 min" and "+60 min" on the notice of the queue: the alarms it names, which return at [at], return later together. */
    private fun extendAction(context: Context, minutes: Int, at: Long, sources: Array<String>): PendingIntent {
        val intent = Intent(context, AlarmReceiver::class.java).setAction(EXTEND_SNOOZE)
            .setData(Uri.Builder().scheme("life-alarm").authority("extend").appendPath(at.toString()).appendPath(minutes.toString()).build())
            .putExtra("minutes", minutes).putExtra("at", at).putExtra("sources", sources)
        // The same button may now speak of fewer alarms.
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** "+30 min" and "+60 min" on the notification of one alarm, snoozed or not: only it rings later, counted from the time it shows. */
    private fun postponeAction(context: Context, job: JSONObject, minutes: Int): PendingIntent {
        val source = job.getString("source")
        val at = job.getLong("at")
        val intent = Intent(context, AlarmReceiver::class.java).setAction(POSTPONE_ALARM)
            .setData(Uri.Builder().scheme("life-alarm").authority("postpone").appendPath(source).appendPath(at.toString())
                .appendPath(minutes.toString()).build())
            .putExtra("source", source).putExtra("at", at).putExtra("minutes", minutes)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    /**
     * Shows these alarms, each with its title and in its group, and brings back those whose notification the user closed.
     * The ones already in place stay as they are, and only the [entering] ones make a sound.
     */
    fun show(context: Context, jobs: List<JSONObject>, entering: Set<String> = emptySet()) {
        val manager = AlarmSystem.notify(context)
        if (jobs.isEmpty() || !manager.areNotificationsEnabled()) return
        try {
            val shown = NoticeGroups.posted(context).associate {
                it.tag to (it.notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() to it.notification.group)
            }
            val now = System.currentTimeMillis()
            for (job in jobs) {
                val id = job.getString("id")
                val tag = tag(id, job.getLong("at"), job.optBoolean("snoozed"))
                if (id in entering || shown[tag] != (title(job) to alarmGroup(job.getLong("at"), now).key)) post(context, job, tag, quiet = id !in entering)
            }
            NoticeGroups.sync(context)
        } catch (error: RuntimeException) {
            // A blocked notification must not interrupt the native ringing queue.
            Log.w(LOG_TAG, "Não foi possível mostrar os avisos dos despertadores.", error)
        }
    }

    /** The notices on screen take the names their alarms have now, in silence. One the user closed stays closed. */
    fun rename(context: Context, jobs: List<JSONObject>) {
        val posted = runCatching { NoticeGroups.posted(context).mapNotNull { it.tag }.toHashSet() }.getOrDefault(hashSetOf())
        show(context, jobs.filter { tag(it.getString("id"), it.getLong("at"), it.optBoolean("snoozed")) in posted })
    }

    private fun title(job: JSONObject) = job.optString("title").ifBlank { "Despertador" }

    private fun post(context: Context, job: JSONObject, tag: String, quiet: Boolean) {
        val id = job.getString("id")
        val at = job.getLong("at")
        val now = System.currentTimeMillis()
        val remaining = at - now
        if (remaining <= 0) return
        val manager = AlarmSystem.notify(context)
        val snoozed = job.optBoolean("snoozed")
        val postponed = job.has(POSTPONED)
        // The panel's alarm has no longer snooze nor "Desativar": its notice opens the case and stays until it is solved there.
        val case = if (domoAlarm(job)) OpenedAlarm.launch(context, OpenedAlarm.AIR_DOMO, tag) else null
        val text = if (case != null && AirDomoWatch.unreachable(context)) "Sem resposta do painel. Toca de novo quando ele voltar"
            else if (case != null) "Volta às ${DateFormat.getTimeFormat(context).format(Date(at))} até você resolver no painel"
            else alarmNoticeText(at, snoozed, postponed, Date(), DateFormat.getTimeFormat(context), DateFormat.getMediumDateFormat(context))
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.channel(context, REMINDER)).setTimeoutAfter(remaining)
            else Notification.Builder(context).apply { if (!quiet) setDefaults(Notification.DEFAULT_ALL) }
        val notification = NoticeGroups.join(context, builder, alarmGroup(at, now), at, quiet, originalTime(job))
            .setSmallIcon(R.drawable.life_notification)
            .setLargeIcon(Icon.createWithResource(context, context.applicationInfo.icon))
            .setContentTitle(title(job)).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setCategory(if (snoozed) Notification.CATEGORY_ALARM else Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(case == null).setOngoing(case != null)
            .setContentIntent(case ?: OpenedAlarm.launch(context, job.getString("source"), tag))
            .apply {
                if (case != null) addAction(Notification.Action.Builder(null, "Abrir caso", case).build())
                else {
                    // The same order as the alarm's card in the app: first later, then off.
                    for (minutes in listOf(30, 60)) addAction(Notification.Action.Builder(null, "+$minutes min", postponeAction(context, job, minutes)).build())
                    addAction(Notification.Action.Builder(null, if (snoozed && !postponed) "Desativar" else "Dispensar",
                        dismissAction(context, id, at, snoozed)).build())
                }
            }
            .build()
        manager.notify(tag, ID, notification)
    }

    /**
     * After "Soneca All" on the ringing notification: the sound already stopped, and the notice offers only longer snoozes
     * for the whole queue, which returns at [at]. [jobs]: the snoozed alarms, with their titles.
     */
    fun showQueueNotice(context: Context, at: Long, jobs: List<JSONObject>, update: Boolean = false) {
        val manager = AlarmSystem.notify(context)
        val remaining = at - System.currentTimeMillis()
        if (jobs.isEmpty() || remaining <= 0 || !manager.areNotificationsEnabled()) return
        try {
            val clock = DateFormat.getTimeFormat(context).format(Date(at))
            val names = jobs.map(::title).distinct()
            val sources = jobs.map { it.getString("source") }.toTypedArray()
            val title = if (jobs.size == 1) "1 despertador em soneca" else "${jobs.size} despertadores em soneca"
            val text = "${if (jobs.size == 1) "Volta" else "Voltam"} às $clock · ${names.dropLast(1).joinToString(", ").ifEmpty { null }?.let { "$it e " }.orEmpty()}${names.last()}"
            // Each save in the app comes by here: only one that says something else is shown again.
            if (update && queueOnScreen(context)?.let {
                    it.getCharSequence(Notification.EXTRA_TITLE)?.toString() == title && it.getCharSequence(Notification.EXTRA_TEXT)?.toString() == text &&
                        it.getStringArray(QUEUE_SOURCES).orEmpty().toSet() == sources.toSet()
                } == true) return
            @Suppress("DEPRECATION")
            val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.channel(context, ALARM)).setTimeoutAfter(remaining)
                else Notification.Builder(context)
            val notice = builder.setSmallIcon(R.drawable.life_notification)
                .setLargeIcon(Icon.createWithResource(context, context.applicationInfo.icon))
                .setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_ALARM).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(update).setAutoCancel(true).setContentIntent(AlarmSystem.launch(context))
                .addExtras(android.os.Bundle().apply { putLong(QUEUE_AT, at); putStringArray(QUEUE_SOURCES, sources) })
                .apply { for (minutes in listOf(30, 60)) addAction(Notification.Action.Builder(null, "+$minutes min", extendAction(context, minutes, at, sources)).build()) }
                .build()
            manager.notify(QUEUE_TAG, ID, notice)
        } catch (error: RuntimeException) {
            Log.w(LOG_TAG, "Não foi possível mostrar o aviso da fila em soneca.", error)
        }
    }

    private fun queueOnScreen(context: Context) =
        AlarmSystem.notify(context).activeNotifications.firstOrNull { it.tag == QUEUE_TAG }?.notification?.extras

    /** The notice of the queue on screen: when its alarms return and which ones they are. */
    fun queueNotice(context: Context): Pair<Long, Set<String>>? = runCatching {
        queueOnScreen(context)?.let { it.getLong(QUEUE_AT) to it.getStringArray(QUEUE_SOURCES).orEmpty().toSet() }
    }.getOrNull()

    fun cancelQueueNotice(context: Context) = AlarmSystem.notify(context).cancel(QUEUE_TAG, ID)

    fun cancel(context: Context, id: String, at: Long, snoozed: Boolean) = NoticeGroups.cancel(context, listOf(tag(id, at, snoozed)), ID)

    fun removeOldChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= 26) AlarmSystem.notify(context).deleteNotificationChannel(OLD_SNOOZE_CHANNEL)
    }

    /** Takes off the screen the notices of the alarms that are no longer to come: in the queue, ended or moved. */
    fun reconcile(context: Context, state: AlarmTurns) {
        val now = System.currentTimeMillis()
        try {
            val posted = NoticeGroups.posted(context).mapNotNull { it.tag }.filter { it.startsWith(PREFIX) }
            val valid = state.ahead(now).map { tag(it.getString("id"), it.getLong("at"), it.optBoolean("snoozed")) }.toHashSet()
            NoticeGroups.cancel(context, posted.filter { it !in valid }, ID)
        } catch (error: RuntimeException) {
            Log.w(LOG_TAG, "Não foi possível conferir os avisos dos despertadores.", error)
        }
    }
}
