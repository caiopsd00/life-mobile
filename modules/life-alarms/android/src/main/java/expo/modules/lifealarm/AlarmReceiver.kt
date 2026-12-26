package expo.modules.lifealarm

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class AlarmReceiver : BroadcastReceiver() {
    companion object {
        private val worker = Executors.newSingleThreadExecutor()
        /** The panel may take seconds to answer: apart, so it never holds the alarms. */
        private val panel = Executors.newSingleThreadExecutor()
        /** Nor does the Life's server hold the panel, or the other way around: asleep, the phone only has internet for a few seconds. */
        private val server = Executors.newSingleThreadExecutor()
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == FIRED && intent.getStringExtra("mode") == ALARM) {
            // Start from the exact-alarm broadcast before doing storage work.
            // That broadcast is exempt from foreground-service start restrictions.
            val ring = Intent(context, RingService::class.java).setAction(RESUME_RINGING)
            try {
                RingStartup.acquire(context, ring)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(ring) else context.startService(ring)
                AlarmDiagnostics.mark(context, "receivedAt")
            } catch (error: RuntimeException) {
                RingStartup.release(ring)
                Log.w(LOG_TAG, "O Android recusou a abertura do serviço de toque.", error)
                AlarmDiagnostics.mark(context, "receivedAt")
                AlarmDiagnostics.failure(context, "Abertura do serviço", error)
                inBackground { AlarmQueue.collect(context, ALARM) }
            }
            return
        }
        when (intent.action) {
            DISMISS_UPCOMING, DISMISS_SNOOZE -> {
                val id = intent.getStringExtra("id") ?: return
                val at = intent.getLongExtra("at", 0L)
                if (at <= 0L) return
                inBackground { AlarmQueue.dismissNotice(context, id, at, snoozed = intent.action == DISMISS_SNOOZE) }
            }
            QUICK_ALARM -> inBackground { EventReminders.create(context, intent) }
            EXTEND_SNOOZE -> {
                val minutes = intent.getIntExtra("minutes", 0)
                val at = intent.getLongExtra("at", 0L)
                if (minutes > 0) inBackground { AlarmQueue.extendSnoozes(context, at, minutes) }
            }
            POSTPONE_ALARM -> {
                val source = intent.getStringExtra("source") ?: return
                val at = intent.getLongExtra("at", 0L)
                val minutes = intent.getIntExtra("minutes", 0)
                inBackground { AlarmQueue.move(context, source, at, at + minutes * 60_000L) }
            }
            FIRED -> if (intent.getStringExtra("mode") == REMINDER) inBackground { deliverReminders(context) }
            AirDomoWatch.CHECK -> {
                // Armed first, so a check that fails or is cut short never ends the watch.
                AirDomoWatch.arm(context)
                apart(server to { LifeServerWatch.check(context) }, panel to { AirDomoWatch.check(context) })
            }
            NOTICE_CLEANUP -> inBackground { NoticeGroups.sync(context) }
            // Blocked in Android's settings, what is armed stays as it is; allowed again, everything is armed as after a restart.
            else -> if (!intent.getBooleanExtra(NotificationManager.EXTRA_BLOCKED_STATE, false)) inBackground {
                AlarmQueue.rearm(context)
                AirDomoWatch.arm(context, 30_000L)
                if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
                    intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) AlarmQueue.restoreNoticesOnce(context)
                if (AlarmSystem.unlocked(context)) AlarmQueue.scheduleRenewal(context, urgent = true)
            }
        }
    }

    private fun inBackground(block: () -> Unit) = apart(worker to block)

    /** The broadcast ends with the last of these. */
    private fun apart(vararg work: Pair<Executor, () -> Unit>) {
        val result = goAsync()
        val left = AtomicInteger(work.size)
        for ((thread, block) in work) thread.execute {
            try { block() }
            catch (error: RuntimeException) { Log.e(LOG_TAG, "Falha ao processar alertas.", error) }
            finally { if (left.decrementAndGet() == 0) result.finish() }
        }
    }

    private fun deliverReminders(context: Context) {
        val status = AlarmSystem.status(context)
        if (status["notifications"] != true || status["reminderChannel"] != true) return
        val due = AlarmQueue.collect(context, REMINDER)
        val delivered = mutableListOf<JSONObject>()
        try {
            val (notices, events) = due.partition { it.optLong("alarmAt") > 0 }
            AlarmQueue.deliverAlarmNotices(context, notices)
            delivered.addAll(notices)
            for (job in events) {
                // It already made its sound before the first unlock: now it only gets its name.
                EventReminders.post(context, job, quiet = job.optBoolean(UNTITLED))
                delivered.add(job)
            }
            if (events.isNotEmpty()) AlarmQueue.noticedEvents(context, events)
        } finally {
            AlarmQueue.finishReminders(context, delivered)
            NoticeGroups.sync(context)
        }
    }
}
