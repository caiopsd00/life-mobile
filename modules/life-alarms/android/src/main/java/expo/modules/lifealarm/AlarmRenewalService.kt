package expo.modules.lifealarm

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.util.UUID

internal object AlarmRenewal {
    private const val JOB_ID = 842
    private const val REGULAR_INTERVAL = 6 * 60 * 60_000L
    private var queuedAt: Long? = null
    private var running = false

    @Synchronized fun update(context: Context, enabled: Boolean, replenishAt: Long, urgent: Boolean = false) {
        if (running || !AlarmSystem.unlocked(context)) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!enabled) {
            scheduler.cancel(JOB_ID)
            queuedAt = null
            return
        }
        val now = System.currentTimeMillis()
        val candidate = if (urgent) now else minOf(now + REGULAR_INTERVAL, replenishAt.takeIf { it > 0 } ?: Long.MAX_VALUE)
        val target = if (urgent) now else maxOf(now + 15 * 60_000L, candidate)
        val existing = queuedAt
        if (existing != null && existing <= target && scheduler.getPendingJob(JOB_ID) != null) return
        val job = JobInfo.Builder(JOB_ID, ComponentName(context, AlarmRenewalService::class.java))
            .setMinimumLatency((target - now).coerceAtLeast(0))
            .setPersisted(true)
            .build()
        if (scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS) queuedAt = target
    }

    @Synchronized fun started() {
        queuedAt = null
        running = true
    }

    @Synchronized fun stopped() {
        running = false
    }
}

class AlarmRenewalService : JobService() {
    private val main = Handler(Looper.getMainLooper())
    private var current: JobParameters? = null
    private var token: String? = null
    private var host: ReactHost? = null
    private var listener: ReactInstanceEventListener? = null
    private val timeout = Runnable { finish(success = false) }

    override fun onStartJob(params: JobParameters): Boolean {
        if (!AlarmSystem.unlocked(this)) return false
        val react = (application as? ReactApplication)?.reactHost ?: return false
        AlarmRenewal.started()
        current = params
        host = react
        val request = UUID.randomUUID().toString()
        token = request
        active = this
        main.postDelayed(timeout, 90_000L)
        val launch = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
                main.post {
                    if (token == request && listener != null) startTask(context, request)
                }
            }
        }
        listener = launch
        react.addReactInstanceEventListener(launch)
        val context = react.currentReactContext
        if (context?.hasActiveReactInstance() == true) startTask(context, request) else react.start()
        return true
    }

    private fun startTask(context: ReactContext, request: String) {
        removeListener()
        val args = Arguments.createMap().apply { putString("request", request) }
        try {
            HeadlessJsTaskContext.getInstance(context).startTask(HeadlessJsTaskConfig("life.renewAlerts", args, 60_000L, true))
        } catch (_: RuntimeException) {
            // Finish after onStartJob returns so JobScheduler has recorded the job as running.
            main.post { if (token == request) finish(success = false) }
        }
    }

    private fun removeListener() {
        listener?.let { host?.removeReactInstanceEventListener(it) }
        listener = null
    }

    private fun clear() {
        main.removeCallbacks(timeout)
        removeListener()
        current = null
        token = null
        host = null
        if (active === this) active = null
        AlarmRenewal.stopped()
    }

    private fun finish(success: Boolean) {
        val params = current ?: return
        clear()
        jobFinished(params, !success)
        if (success) AlarmQueue.scheduleRenewal(this)
    }

    override fun onStopJob(params: JobParameters): Boolean {
        if (current === params) clear()
        return true
    }

    override fun onDestroy() {
        if (current != null) clear()
        super.onDestroy()
    }

    companion object {
        @Volatile private var active: AlarmRenewalService? = null

        internal fun complete(request: String, success: Boolean) {
            val service = active ?: return
            service.main.post { if (service.token == request) service.finish(success) }
        }
    }
}
