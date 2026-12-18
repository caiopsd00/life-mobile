package expo.modules.lifealarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** A guest message the Air Domo panel says needs the host. */
internal data class AttentionItem(val id: String, val name: String, val reason: String, val text: String)

/**
 * Asks the Air Domo panel, through the private network, which guest messages need the host, and notifies each one once.
 * It runs every 15 minutes while the panel address is saved, and stops when it is cleared. It asks for no network: that
 * constraint needs another permission, and without a connection the check only fails until the next run.
 */
internal object AirDomoWatch {
    private const val JOB_ID = 843
    private const val PREFS = "life.air-domo"
    private const val CHANNEL = "air-domo"

    fun update(context: Context, address: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("address", address.trim()).apply()
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (address.isBlank()) return scheduler.cancel(JOB_ID)
        if (scheduler.getPendingJob(JOB_ID) != null) return
        scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, AirDomoWatchService::class.java))
            .setPeriodic(15 * 60_000L)
            .setPersisted(true)
            .build())
    }

    /** The open items not notified yet. */
    fun fresh(items: List<AttentionItem>, seen: Set<String>) = items.filter { it.id !in seen }

    fun parse(body: String): List<AttentionItem> {
        val items = JSONObject(body).optJSONArray("items") ?: return emptyList()
        return (0 until items.length()).mapNotNull { index ->
            val item = items.optJSONObject(index) ?: return@mapNotNull null
            AttentionItem(item.optString("id"), item.optString("name"), item.optString("reason"), item.optString("text")).takeIf { it.id.isNotEmpty() }
        }
    }

    fun check(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val address = prefs.getString("address", "").orEmpty().trimEnd('/')
        if (address.isEmpty()) return
        val items = runCatching {
            val connection = URL("$address/api/attention").openConnection() as HttpURLConnection
            connection.connectTimeout = 15_000
            connection.readTimeout = 15_000
            connection.instanceFollowRedirects = false
            try {
                if (connection.responseCode != 200) null else parse(connection.inputStream.bufferedReader().use { it.readText() })
            } finally { connection.disconnect() }
        }.getOrNull() ?: return
        val seen = prefs.getStringSet("seen", emptySet()).orEmpty()
        fresh(items, seen).forEach { notify(context, it) }
        // Only the open ones are kept: an item closed on the panel no longer counts.
        prefs.edit().putStringSet("seen", items.map { it.id }.toSet()).apply()
    }

    private fun notify(context: Context, item: AttentionItem) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Air Domo", NotificationManager.IMPORTANCE_DEFAULT))
        val title = "A mensagem de ${item.name} precisa da sua atenção"
        val details = listOf(item.text, item.reason).filter { it.isNotBlank() }.joinToString("\n")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL)
            else Notification.Builder(context).apply { setDefaults(Notification.DEFAULT_ALL) }
        val notice = builder.setSmallIcon(R.drawable.life_notification)
            .setContentTitle(title)
            .setContentText(item.text.ifBlank { item.reason })
            .setStyle(Notification.BigTextStyle().bigText(details))
            .setContentIntent(AlarmSystem.launch(context))
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify("air-domo:${item.id}", 0, notice) }
    }
}

class AirDomoWatchService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread(name = "air-domo-watch") {
            AirDomoWatch.check(applicationContext)
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}
