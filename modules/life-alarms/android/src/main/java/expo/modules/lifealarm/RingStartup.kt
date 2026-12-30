package expo.modules.lifealarm

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.util.Log

// AlarmManager releases its CPU lock when onReceive returns. Hold a bounded
// handoff until the service has started the turn and acquired its ringing lock.
// Receiver and service callbacks run on the main thread in the same process.
internal object RingStartup {
    private const val EXTRA = "life.alarm.START_TOKEN"
    private var token = 0L
    private var lock: PowerManager.WakeLock? = null

    /** Opens the service that rings the queue, on the main thread. Tells if Android let it. */
    fun open(context: Context): Boolean {
        val ring = Intent(context, RingService::class.java).setAction(RESUME_RINGING)
        return try {
            acquire(context, ring)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(ring) else context.startService(ring)
            true
        } catch (error: RuntimeException) {
            release(ring)
            Log.w(LOG_TAG, "O Android recusou a abertura do serviço de toque.", error)
            AlarmDiagnostics.failure(context, "Abertura do serviço", error)
            false
        }
    }

    private fun acquire(context: Context, intent: Intent) {
        val wake = lock ?: context.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Life:AlarmDelivery").also {
                it.setReferenceCounted(false)
                lock = it
            }
        wake.acquire(60_000L)
        intent.putExtra(EXTRA, ++token)
    }

    fun release(intent: Intent?) {
        if (intent == null || !intent.hasExtra(EXTRA) || intent.getLongExtra(EXTRA, 0) != token) return
        lock?.let { if (it.isHeld) it.release() }
        lock = null
    }
}
