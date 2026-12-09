package expo.modules.lifealarm

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.UserManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

internal const val ALARM = "alarm"
internal const val REMINDER = "notification"
internal const val FIRED = "life.alarm.FIRED"
internal const val RESUME_RINGING = "life.alarm.RESUME"

internal object AlarmQueue {
    private const val QUEUE = "life_alarm_queue"
    private const val LEGACY_QUEUE = "vida_alarm_queue"
    private const val RETRY = 15_000L

    private fun prefs(c: Context, name: String = QUEUE) =
        c.createDeviceProtectedStorageContext().getSharedPreferences(name, Context.MODE_PRIVATE)
    private fun details(c: Context, name: String = QUEUE) =
        c.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)
    fun unlocked(c: Context) = c.getSystemService(UserManager::class.java).isUserUnlocked

    private fun presentationKey(job: JSONObject) = "${job.getString("source")}:${job.optString("mode")}:${job.has("alarmAt")}"

    private fun updatePresentation(c: Context, jobs: List<JSONObject>) {
        val updated = JSONObject()
        for (job in jobs) {
            val item = JSONObject().put("title", job.optString("title"))
            job.optString("toneUri").takeIf { it.isNotEmpty() }?.let { item.put("toneUri", it) }
            updated.put(presentationKey(job), item)
        }
        check(details(c).edit().putString("presentation", updated.toString()).commit())
    }

    private fun presentation(c: Context) =
        if (unlocked(c)) JSONObject(details(c).getString("presentation", null)
            ?: details(c, LEGACY_QUEUE).getString("presentation", "{}") ?: "{}") else JSONObject()

    private fun withPresentation(job: JSONObject, saved: JSONObject): JSONObject {
        val presentation = saved.optJSONObject(presentationKey(job)) ?: return job
        return JSONObject(job.toString()).apply {
            presentation.optString("title").takeIf { it.isNotEmpty() }?.let { put("title", it) }
            presentation.optString("toneUri").takeIf { it.isNotEmpty() }?.let { put("toneUri", it) }
        }
    }

    private fun withoutPresentation(job: JSONObject) = JSONObject(job.toString()).apply {
        remove("title")
        remove("toneUri")
    }

    private fun state(c: Context): AlarmTurns {
        val saved = prefs(c).getString("state", null)
        if (saved != null) return AlarmTurns(JSONObject(saved))
        val oldState = prefs(c, LEGACY_QUEUE).getString("state", null)
        if (oldState != null) return AlarmTurns(JSONObject(oldState)).also { persist(c, it) }
        if (!unlocked(c)) return AlarmTurns()
        val legacy = details(c, LEGACY_QUEUE)
        val jobs = objects(JSONArray(legacy.getString("jobs", "[]") ?: "[]"))
        val signatures = JSONObject()
        (jobs.map { it.getString("source") } + legacy.getStringSet("sources", emptySet()).orEmpty())
            .forEach { signatures.put(it, "") }
        val initial = AlarmTurns(JSONObject().put("jobs", JSONArray(jobs.map(::withoutPresentation)))
            .put("pauses", JSONObject(legacy.getString("pauses", "{}") ?: "{}")).put("signatures", signatures))
        if (jobs.isNotEmpty()) updatePresentation(c, jobs)
        persist(c, initial)
        return initial
    }

    private fun persist(c: Context, state: AlarmTurns) {
        check(prefs(c).edit().putString("state", state.encode().toString()).commit()) { "Não foi possível gravar a fila de alertas." }
    }

    private fun operation(c: Context, mode: String, recovery: Boolean = false) = PendingIntent.getBroadcast(c, (if (mode == ALARM) 50 else 51) + if (recovery) 10 else 0,
        Intent(c, AlarmReceiver::class.java).setAction(FIRED).putExtra("mode", mode), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun launch(c: Context): PendingIntent? = c.packageManager.getLaunchIntentForPackage(c.packageName)?.let {
        PendingIntent.getActivity(c, 52, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    fun notify(c: Context) = c.getSystemService(NotificationManager::class.java)
    fun channel(c: Context, mode: String): String {
        val legacy = if (mode == ALARM) "vida_alarm" else "vida_agenda"
        // Android keeps each user's notification settings attached to the original channel ID.
        if (Build.VERSION.SDK_INT >= 26 && notify(c).getNotificationChannel(legacy) != null) return legacy
        return if (mode == ALARM) "life_alarm" else "life_agenda"
    }
    private fun exact(m: AlarmManager) = Build.VERSION.SDK_INT < 31 || m.canScheduleExactAlarms()
    private fun notes(c: Context) = notify(c).areNotificationsEnabled()
    fun status(c: Context): Map<String, Boolean> {
        ensureChannels(c)
        val n = notify(c)
        val alarmChannel = Build.VERSION.SDK_INT < 26 || (n.getNotificationChannel(channel(c, ALARM))?.importance ?: 0) > 0
        val reminderChannel = Build.VERSION.SDK_INT < 26 || (n.getNotificationChannel(channel(c, REMINDER))?.importance ?: 0) > 0
        return mapOf("exact" to exact(c.getSystemService(AlarmManager::class.java)), "notifications" to notes(c),
            "alarmChannel" to alarmChannel, "reminderChannel" to reminderChannel,
            "fullScreen" to (Build.VERSION.SDK_INT < 34 || n.canUseFullScreenIntent()))
    }

    fun ensureChannels(c: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            notify(c).createNotificationChannel(NotificationChannel(channel(c, ALARM), "Despertadores", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            })
            notify(c).createNotificationChannel(NotificationChannel(channel(c, REMINDER), "Lembretes da agenda", NotificationManager.IMPORTANCE_DEFAULT))
        }
    }
    @Synchronized fun replace(c: Context, incoming: JSONArray, signatures: JSONObject, pauses: JSONObject, generatedAt: Long, renewAt: Long) {
        val state = state(c)
        val jobs = objects(incoming)
        state.replace(jobs.map(::withoutPresentation), signatures, pauses, generatedAt, renewAt)
        // Preserve labels for active/snoozed items whose occurrence is already in the past.
        val keys = jobs.map(::presentationKey).toHashSet()
        val saved = presentation(c)
        updatePresentation(c, state.jobs.filter { presentationKey(it) !in keys }.map { withPresentation(it, saved) } + jobs)
        persist(c, state)
        arm(c, state)
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime)
    }

    @Synchronized fun rearm(c: Context) {
        arm(c, state(c))
    }

    private fun arm(c: Context, state: AlarmTurns) {
        val manager = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        val status = status(c)
        for (mode in listOf(ALARM, REMINDER)) {
            val intent = operation(c, mode)
            val pending = state.waiting(mode)
            val active = pending.firstOrNull { it.has(RING_UNTIL) }
            val recovery = when {
                active?.optBoolean(PRESENTED) == true -> active.getLong(RING_UNTIL).coerceAtLeast(now + RETRY)
                pending.isNotEmpty() -> now + RETRY
                else -> Long.MAX_VALUE
            }
            val scheduled = state.jobs.asSequence().filter { it.getString("mode") == mode && !it.optBoolean(AWAITING) }
                .map { it.getLong("at") }.filter { it >= now - MAX_DELAY }.minOrNull()
            val retryIntent = operation(c, mode, recovery = true)
            val enabled = status["notifications"] == true && status[if (mode == ALARM) "alarmChannel" else "reminderChannel"] == true
            val canExact = exact(manager)
            try {
                val allowed = enabled && (mode != ALARM || canExact)
                if (scheduled == null || !allowed) {
                    manager.cancel(intent)
                } else {
                    val time = maxOf(now + 250, scheduled)
                    if (mode == ALARM) manager.setAlarmClock(AlarmManager.AlarmClockInfo(time, launch(c) ?: intent), intent)
                    else if (canExact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, intent)
                    else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, intent)
                }
                if (recovery == Long.MAX_VALUE || !allowed) manager.cancel(retryIntent)
                else if (canExact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, recovery, retryIntent)
                else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, recovery, retryIntent)
            } catch (_: SecurityException) { /* Permission can change while arming. */ }
        }
    }

    @Synchronized fun collect(c: Context, mode: String): List<JSONObject> {
        val state = state(c)
        if (state.collect(mode, System.currentTimeMillis())) persist(c, state)
        arm(c, state)
        val saved = presentation(c)
        return state.waiting(mode).map { withPresentation(it, saved) }
    }

    @Synchronized fun next(c: Context): RingingAlarm? {
        val state = state(c)
        val job = state.selectAlarm(System.currentTimeMillis()) ?: return null
        persist(c, state)
        arm(c, state)
        return RingingAlarm(withPresentation(job, presentation(c)))
    }

    @Synchronized fun presented(c: Context, job: JSONObject) {
        val state = state(c)
        if (!state.presented(job)) return
        persist(c, state)
        arm(c, state)
    }

    @Synchronized fun finish(c: Context, job: JSONObject, snooze: Boolean = false) {
        val state = state(c)
        if (!state.finish(job, System.currentTimeMillis(), snooze)) return
        persist(c, state)
        arm(c, state)
    }

    @Synchronized fun scheduleRenewal(c: Context, urgent: Boolean = false) {
        val state = state(c)
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime, urgent)
    }

}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != FIRED) {
            AlarmQueue.rearm(context)
            if (AlarmQueue.unlocked(context)) AlarmQueue.scheduleRenewal(context, urgent = true)
            return
        }
        val mode = intent.getStringExtra("mode") ?: return
        if (mode != ALARM && mode != REMINDER) return
        val status = AlarmQueue.status(context)
        if (status["notifications"] != true || status[if (mode == ALARM) "alarmChannel" else "reminderChannel"] != true) return
        val due = AlarmQueue.collect(context, mode)
        if (due.isEmpty()) return
        if (mode == ALARM) {
            val ring = Intent(context, RingService::class.java).setAction(RESUME_RINGING)
            try {
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(ring) else context.startService(ring)
            } catch (error: IllegalStateException) {
                Log.w("LifeAlarms", "O Android adiou o serviço de toque.", error)
            }
        } else for (job in due) {
            @Suppress("DEPRECATION")
            val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmQueue.channel(context, REMINDER)) else Notification.Builder(context).setDefaults(Notification.DEFAULT_ALL)
            val alarmAt = job.optLong("alarmAt")
            val message = if (alarmAt > 0) {
                val formatted = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(alarmAt))
                "Próximo despertador · $formatted"
            } else "Lembrete da agenda · Life"
            val n = b.setSmallIcon(android.R.drawable.ic_popup_reminder).setContentTitle(job.optString("title", "Lembrete"))
                .setContentText(message).setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
                .setContentIntent(AlarmQueue.launch(context)).build()
            AlarmQueue.notify(context).notify(job.optString("id"), 1, n)
            AlarmQueue.finish(context, job)
        }
    }
}
