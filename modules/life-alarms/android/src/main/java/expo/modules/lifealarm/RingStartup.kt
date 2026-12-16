package expo.modules.lifealarm

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.os.PowerManager

// AlarmManager releases its CPU lock when onReceive returns. Hold a bounded
// handoff until the service has started the turn and acquired its ringing lock.
// Receiver and service callbacks run on the main thread in the same process.
internal object RingStartup {
    private const val EXTRA = "life.alarm.START_TOKEN"
    private var token = 0L
    private var lock: PowerManager.WakeLock? = null

    fun acquire(context: Context, intent: Intent) {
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
