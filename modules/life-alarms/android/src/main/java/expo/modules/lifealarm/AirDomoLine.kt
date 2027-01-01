package expo.modules.lifealarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import org.json.JSONObject
import kotlin.concurrent.thread

/** What the panel says on the line: which set of things waits for the host, as a mark that changes with it, and whether the chat goes on. */
internal data class LineAnswer(val mark: String, val talking: Boolean)

/**
 * While the panel chats with a guest, the phone stays on the line with it: each question is only answered when something new waits
 * for the host, so his alarm comes at once, also with the phone asleep, and not on the next turn of [AirDomoWatch].
 */
internal object AirDomoLine {
    /** Longer than the panel holds a question without news. */
    const val HOLD = 35_000L
    /** Out of touch in the middle of a chat, as when the phone changes networks: how soon it tries again, and how many times. */
    private const val AGAIN = 5_000L
    private const val TRIES = 12
    @Volatile var on = false

    fun parse(body: String): LineAnswer? = runCatching { JSONObject(body).run { LineAnswer(getString("mark"), getBoolean("talking")) } }.getOrNull()

    fun ask(address: String, heard: String): LineAnswer? = askPrivately("$address/api/attention/line?heard=$heard", HOLD)?.let(::parse)

    /** On the line until the chat ends, or the panel is out of reach for too long. [follow]: has the phone ring for what waits now, and tells if it could. */
    fun listen(ask: (heard: String) -> LineAnswer?, follow: () -> Boolean, rest: (Long) -> Unit) {
        var heard = ""
        var missed = 0
        while (missed < TRIES) {
            val answer = ask(heard)
            // What could not be followed is not taken as heard: the panel says it again right away.
            if (answer == null || answer.mark != heard && !follow()) {
                missed++
                rest(AGAIN)
                continue
            }
            if (!answer.talking) return
            missed = 0
            heard = answer.mark
        }
    }

    /** Android only lets it start from the exact alarm that asks the panel, or with the app open. Refused, the next turn tries again. */
    fun open(context: Context) {
        if (on) return
        val line = Intent(context, AirDomoLineService::class.java)
        try { if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(line) else context.startService(line) }
        catch (error: RuntimeException) { Log.w(LOG_TAG, "O Android não deixou ficar na linha com o painel.", error) }
    }
}

class AirDomoLineService : Service() {
    private companion object {
        const val NOTICE_ID = 842
        const val CHANNEL = "air-domo-chat"
    }
    private val main = Handler(Looper.getMainLooper())
    private var lock: PowerManager.WakeLock? = null
    private var last = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        last = startId
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTICE_ID, notice(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED) else startForeground(NOTICE_ID, notice())
        } catch (error: RuntimeException) {
            Log.w(LOG_TAG, "O Android não deixou ficar na linha com o painel.", error)
            stopSelf(startId)
            return START_NOT_STICKY
        }
        if (AirDomoLine.on) return START_NOT_STICKY
        AirDomoLine.on = true
        lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Life:AirDomoLine").apply { setReferenceCounted(false) }
        thread(name = "air-domo-line") {
            runCatching {
                AirDomoLine.listen({ heard ->
                    // Renewed at each question: one that never ends does not keep the phone awake.
                    lock?.acquire(AirDomoLine.HOLD + 30_000L)
                    AirDomoWatch.onLine(this, heard)
                }, {
                    AirDomoWatch.check(this).also {
                        // Android holds an alarm set for now for 5 seconds. With this service in the foreground, it may ring without waiting for it.
                        if (AlarmQueue.dueNow(this)) main.post { RingStartup.open(this) }
                    }
                }, { Thread.sleep(it) })
            }.onFailure { Log.w(LOG_TAG, "A linha com o painel caiu.", it) }
            main.post {
                AirDomoLine.on = false
                // One asked for meanwhile keeps the service, already in the foreground, for its own call.
                stopSelf(last)
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        lock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun notice(): Notification {
        if (Build.VERSION.SDK_INT >= 26) AlarmSystem.notify(this).run {
            if (getNotificationChannel(CHANNEL) == null) createNotificationChannel(NotificationChannel(CHANNEL, "Conversa com hóspede", NotificationManager.IMPORTANCE_LOW))
        }
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return builder.setSmallIcon(R.drawable.life_notification)
            .setContentTitle("Conversando com hóspede").setContentText("O que precisar de você toca na hora.")
            .setContentIntent(OpenedAlarm.launch(this, OpenedAlarm.AIR_DOMO, CHANNEL))
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).build()
    }
}
