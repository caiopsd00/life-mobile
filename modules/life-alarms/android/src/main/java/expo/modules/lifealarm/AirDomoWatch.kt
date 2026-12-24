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
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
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
 * for what he has to approve, another for a payment, and a notification for what he only has to know. An alarm ends only
 * when the panel says nothing of it waits anymore. It asks every [PERIOD] with an exact alarm, which wakes the phone; asleep,
 * Android may hold it for some more minutes. The periodic job is the net below: it brings the exact alarm back if Android
 * dropped it.
 */
internal object AirDomoWatch {
    const val CHECK = "life.air-domo.CHECK"
    private const val JOB_ID = 843
    private const val REQUEST = 844
    private const val PERIOD = 5 * 60_000L
    /** How long before a snooze returns the panel is asked if it still has to: more than the panel may take to answer. */
    private const val AHEAD = 30_000L
    private const val PREFS = "life.air-domo"
    private const val CHANNEL = "air-domo"
    /** A broadcast has little time: a panel that does not answer is asked again on the next turn. */
    private const val TIMEOUT = 8_000
    /** The most one question takes: [TIMEOUT] starts again at each address and at each read. */
    private const val ANSWER = 15_000L
    private val asking = ReentrantLock()
    /** Without an answer for this long there is nowhere to solve the case: its alarm waits in silence for the panel to be back. */
    private const val SILENCE = 15 * 60_000L
    private const val ANSWERED = "answeredAt"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun update(context: Context, address: String) {
        prefs(context).edit().putString("address", address.trim()).apply()
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (address.isBlank()) {
            scheduler.cancel(JOB_ID)
            context.getSystemService(AlarmManager::class.java).cancel(turn(context))
            for (kind in listOf(DOMO_APPROVE, DOMO_PAYMENT)) end(context, kind)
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

    /** Whether the panel has not answered for too long, as with the private network off. */
    fun unreachable(context: Context): Boolean {
        if (!AlarmSystem.unlocked(context)) return false
        val answered = prefs(context).getLong(ANSWERED, 0L)
        return answered > 0L && System.currentTimeMillis() - answered > SILENCE
    }

    /** After a snooze of the panel's alarm: what was solved meanwhile, here or on another screen, does not ring again. */
    fun askBeforeReturn(context: Context, finished: List<AlarmFinish>) {
        val at = finished.mapNotNull { it.snoozed }.filter(::domoAlarm).minOfOrNull { it.getLong("at") } ?: return
        arm(context, at - AHEAD - System.currentTimeMillis())
    }

    /** Asks right now, as when a case was just solved on the panel's own page. */
    fun checkNow(context: Context) {
        thread(name = "air-domo-check") {
            runCatching { check(context) }.onFailure { Log.w(LOG_TAG, "Consulta ao painel falhou.", it) }
        }
    }

    /** Nothing of this [kind] waits anymore: its alarm leaves the queue. It stops if it rings; behind another one, the count follows. */
    private fun end(context: Context, kind: String) {
        if (!AlarmQueue.endDomo(context, kind)) return
        Handler(Looper.getMainLooper()).post {
            val ringing = RingScreen.alarm ?: return@post
            runCatching { context.startService(ringAction(context, if (ringing.job.optString(DOMO) == kind) SOLVED else REFRESH, ringing)) }
                .onFailure { Log.w(LOG_TAG, "Não foi possível atualizar o toque com o caso resolvido.", it) }
        }
    }

    /** The open items not told yet. */
    fun fresh(items: List<AttentionItem>, seen: Set<String>) = items.filter { it.id !in seen }

    /** Null when the answer is not the panel's list: only the panel itself says that nothing waits anymore. */
    fun parse(body: String): List<AttentionItem>? {
        val items = JSONObject(body).optJSONArray("items") ?: return null
        return (0 until items.length()).mapNotNull { index ->
            val item = items.optJSONObject(index) ?: return@mapNotNull null
            AttentionItem(item.optString("id"), item.optString("name"), item.optString("reason"), item.optString("text"), item.optString("title"),
                item.optString("sound").takeIf { it == DOMO_APPROVE || it == DOMO_PAYMENT } ?: AttentionItem.NOTICE).takeIf { it.id.isNotEmpty() }
        }
    }

    /** What the panel at [address] says, or null without a whole answer within [limit], from the search for the address to the last read. */
    fun ask(address: String, limit: Long = ANSWER): List<AttentionItem>? = runCatching {
        val connection = URL("$address/api/attention").openConnection() as HttpURLConnection
        connection.connectTimeout = TIMEOUT
        connection.readTimeout = TIMEOUT
        connection.instanceFollowRedirects = false
        val answer = FutureTask { if (connection.responseCode != 200) null else parse(connection.inputStream.bufferedReader().use { it.readText() }) }
        thread(name = "air-domo-ask", isDaemon = true) { answer.run() }
        // Nothing interrupts the search for an address: past the limit its thread is left to end by itself.
        try { answer.get(limit, TimeUnit.MILLISECONDS) } finally { connection.disconnect() }
    }.getOrNull()

    /** One question at a time, each with its answer followed. Waiting for the one before has a limit too: a broadcast has little time. */
    fun check(context: Context) {
        if (asking.tryLock(ANSWER, TimeUnit.MILLISECONDS)) try { follow(context) } finally { asking.unlock() }
    }

    private fun follow(context: Context) {
        if (!AlarmSystem.unlocked(context)) return
        val prefs = prefs(context)
        val address = prefs.getString("address", "").orEmpty().trimEnd('/')
        if (address.isEmpty()) return
        val items = ask(address)
        val returned = unreachable(context)
        // Never answered before, the wait counts from the first try.
        if (items != null || !prefs.contains(ANSWERED)) prefs.edit().putLong(ANSWERED, System.currentTimeMillis()).apply()
        if (items == null) return
        val seen = prefs.getStringSet("seen", emptySet()).orEmpty()
        val fresh = fresh(items, seen)
        for (kind in listOf(DOMO_APPROVE, DOMO_PAYMENT)) {
            val waiting = items.filter { it.sound == kind }
            if (waiting.isEmpty()) end(context, kind) else AlarmQueue.callDomo(context, kind, domoTitle(waiting), returned || fresh.any { it.sound == kind })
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
