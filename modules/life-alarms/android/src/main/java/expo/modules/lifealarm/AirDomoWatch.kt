package expo.modules.lifealarm

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Something the Air Domo panel says waits for the host. [sound]: which alarm calls him, or [NOTICE] for a plain notification. */
internal data class AttentionItem(val id: String, val name: String, val reason: String, val text: String, val title: String = "", val sound: String = NOTICE) {
    companion object { const val NOTICE = "aviso" }
}

/** What to ring for one kind of item: nothing new, or the title of the alarm that speaks for all of them. */
internal fun domoTitle(items: List<AttentionItem>): String = items.singleOrNull()
    // The contact's name carries the stay after "Air Domo", which does not help who just woke up.
    ?.let { listOf(it.title, it.name.substringBefore(" Air Domo")).filter(String::isNotBlank).joinToString(" · ") }
    ?: "Air Domo · ${items.size} esperam você"

/**
 * Asks the Air Domo panel, through the private network, what waits for the host, and calls him once for each thing: an alarm
 * for what he has to approve, another for a payment, and a notification for what he only has to know. It asks every
 * [PERIOD] with an exact alarm, which wakes the phone; asleep, Android may hold it for some more minutes. The periodic job
 * is the net below: it brings the exact alarm back if Android dropped it.
 */
internal object AirDomoWatch {
    const val CHECK = "life.air-domo.CHECK"
    private const val JOB_ID = 843
    private const val REQUEST = 844
    private const val PERIOD = 5 * 60_000L
    private const val PREFS = "life.air-domo"
    private const val CHANNEL = "air-domo"
    /** A broadcast has little time: a panel that does not answer is asked again on the next turn. */
    private const val TIMEOUT = 8_000

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun update(context: Context, address: String) {
        prefs(context).edit().putString("address", address.trim()).apply()
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (address.isBlank()) {
            scheduler.cancel(JOB_ID)
            context.getSystemService(AlarmManager::class.java).cancel(turn(context))
            for (kind in listOf(DOMO_APPROVE, DOMO_PAYMENT)) AlarmQueue.endDomo(context, kind)
            return
        }
        // Soon after the app opens, what already waits shows without the wait of a whole turn.
        arm(context, 2_000L)
        if (scheduler.getPendingJob(JOB_ID) != null) return
        scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, AirDomoWatchService::class.java))
            .setPeriodic(15 * 60_000L)
            .setPersisted(true)
            .build())
    }

    private fun turn(context: Context) = PendingIntent.getBroadcast(context, REQUEST, Intent(context, AlarmReceiver::class.java).setAction(CHECK),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun arm(context: Context, wait: Long = PERIOD) {
        // The address opens only after the first unlock.
        if (!AlarmSystem.unlocked(context) || prefs(context).getString("address", "").isNullOrBlank()) return
        val manager = context.getSystemService(AlarmManager::class.java)
        val at = System.currentTimeMillis() + wait
        try {
            if (AlarmSystem.exact(manager)) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, turn(context))
            else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, turn(context))
        } catch (error: SecurityException) { Log.w(LOG_TAG, "O Android não deixou agendar a consulta ao painel.", error) }
    }

    /** The open items not told yet. */
    fun fresh(items: List<AttentionItem>, seen: Set<String>) = items.filter { it.id !in seen }

    fun parse(body: String): List<AttentionItem> {
        val items = JSONObject(body).optJSONArray("items") ?: return emptyList()
        return (0 until items.length()).mapNotNull { index ->
            val item = items.optJSONObject(index) ?: return@mapNotNull null
            AttentionItem(item.optString("id"), item.optString("name"), item.optString("reason"), item.optString("text"), item.optString("title"),
                item.optString("sound").takeIf { it == DOMO_APPROVE || it == DOMO_PAYMENT } ?: AttentionItem.NOTICE).takeIf { it.id.isNotEmpty() }
        }
    }

    @Synchronized fun check(context: Context) {
        if (!AlarmSystem.unlocked(context)) return
        val prefs = prefs(context)
        val address = prefs.getString("address", "").orEmpty().trimEnd('/')
        if (address.isEmpty()) return
        val items = runCatching {
            val connection = URL("$address/api/attention").openConnection() as HttpURLConnection
            connection.connectTimeout = TIMEOUT
            connection.readTimeout = TIMEOUT
            connection.instanceFollowRedirects = false
            try {
                if (connection.responseCode != 200) null else parse(connection.inputStream.bufferedReader().use { it.readText() })
            } finally { connection.disconnect() }
        }.getOrNull() ?: return
        val seen = prefs.getStringSet("seen", emptySet()).orEmpty()
        val fresh = fresh(items, seen)
        for (kind in listOf(DOMO_APPROVE, DOMO_PAYMENT)) {
            val waiting = items.filter { it.sound == kind }
            if (waiting.isEmpty()) AlarmQueue.endDomo(context, kind)
            else if (fresh.any { it.sound == kind }) AlarmQueue.ringDomo(context, kind, domoTitle(waiting))
        }
        fresh.filter { it.sound == AttentionItem.NOTICE }.forEach { notify(context, it) }
        // Only the open ones are kept: an item closed on the panel no longer counts.
        prefs.edit().putStringSet("seen", items.map { it.id }.toSet()).apply()
    }

    private fun notify(context: Context, item: AttentionItem) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Air Domo", NotificationManager.IMPORTANCE_DEFAULT))
        val title = listOf("Air Domo", item.name).filter { it.isNotBlank() }.joinToString(" · ")
        val details = listOf(item.reason, item.text).filter { it.isNotBlank() }.joinToString("\n")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL)
            else Notification.Builder(context).apply { setDefaults(Notification.DEFAULT_ALL) }
        val notice = builder.setSmallIcon(R.drawable.life_notification)
            .setContentTitle(title)
            .setContentText(item.reason.ifBlank { item.text })
            .setStyle(Notification.BigTextStyle().bigText(details))
            .setContentIntent(OpenedAlarm.launch(context, OpenedAlarm.AIR_DOMO, "air-domo:${item.id}"))
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify("air-domo:${item.id}", 0, notice) }
    }
}

class AirDomoWatchService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread(name = "air-domo-watch") {
            runCatching { AirDomoWatch.check(applicationContext) }.onFailure { Log.w(LOG_TAG, "Consulta ao painel falhou.", it) }
            AirDomoWatch.arm(applicationContext)
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}
