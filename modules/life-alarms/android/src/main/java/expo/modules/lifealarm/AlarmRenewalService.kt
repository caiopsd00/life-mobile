package expo.modules.lifealarm

import android.Manifest
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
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
    const val REGULAR = 842
    private const val SERVER = 845
    private const val REGULAR_INTERVAL = 6 * 60 * 60_000L
    private var queuedAt: Long? = null
    val turns = RenewalTurns()

    @Synchronized fun update(context: Context, enabled: Boolean, replenishAt: Long, urgent: Boolean = false) {
        if (turns.runs(REGULAR) || !AlarmSystem.unlocked(context)) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!enabled) {
            scheduler.cancel(REGULAR)
            queuedAt = null
            return
        }
        val now = System.currentTimeMillis()
        val candidate = if (urgent) now else minOf(now + REGULAR_INTERVAL, replenishAt.takeIf { it > 0 } ?: Long.MAX_VALUE)
        val target = if (urgent) now else maxOf(now + 15 * 60_000L, candidate)
        val existing = queuedAt
        if (existing != null && existing <= target && scheduler.getPendingJob(REGULAR) != null) return
        val job = JobInfo.Builder(REGULAR, ComponentName(context, AlarmRenewalService::class.java))
            .setMinimumLatency((target - now).coerceAtLeast(0))
            .setPersisted(true)
            .build()
        if (scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS) queuedAt = target
    }

    /**
     * Right away and apart from the regular one, for what the server has for the alarms: also with none in the plan yet, as before
     * the first one made on the computer. One that did not begin gives way to this, which may find Android with time to give again.
     */
    @Synchronized fun now(context: Context) {
        if (!AlarmSystem.unlocked(context) || !turns.asked(SERVER)) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val job = { JobInfo.Builder(SERVER, ComponentName(context, AlarmRenewalService::class.java)).apply {
            // Asleep, Android only gives internet to the one that asks for it, and only lets an app that may see the network ask.
            if (context.checkSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) == PackageManager.PERMISSION_GRANTED)
                setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        } }
        if (Build.VERSION.SDK_INT >= 31 && scheduler.schedule(job().setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return
        // Android gives each app so much time in a hurry. The old ones refuse a job with no condition at all.
        scheduler.schedule(job().setMinimumLatency(0L).build())
    }

    /** Android started this one. Tells whether it is its turn already. */
    @Synchronized fun started(job: Int): Boolean {
        if (job == REGULAR) queuedAt = null
        return turns.start(job)
    }
}

class AlarmRenewalService : JobService() {
    private val main = Handler(Looper.getMainLooper())
    /** What Android started each renewal with, by its job. */
    private val started = mutableMapOf<Int, JobParameters>()
    private var token: String? = null
    private var host: ReactHost? = null
    private var listener: ReactInstanceEventListener? = null
    private val timeout = Runnable { finish(success = false) }

    override fun onStartJob(params: JobParameters): Boolean {
        if (!AlarmSystem.unlocked(this)) return false
        if ((application as? ReactApplication)?.reactHost == null) return false
        started[params.jobId] = params
        if (AlarmRenewal.started(params.jobId)) begin()
        return true
    }

    private fun begin() {
        val react = checkNotNull((application as ReactApplication).reactHost)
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
        token = null
        host = null
        if (active === this) active = null
    }

    private fun finish(success: Boolean) {
        val params = started.remove(AlarmRenewal.turns.current) ?: return
        clear()
        AlarmRenewal.turns.end(params.jobId)
        // What the server has and did not come, the next question to it finds again.
        jobFinished(params, !success && params.jobId == AlarmRenewal.REGULAR)
        if (success) AlarmQueue.scheduleRenewal(this)
        if (AlarmRenewal.turns.askedMeanwhile()) AlarmRenewal.now(this)
        if (started.isNotEmpty()) begin()
    }

    override fun onStopJob(params: JobParameters): Boolean {
        // Known by its job: Android does not give back the same object it started it with.
        if (started.remove(params.jobId) != null && AlarmRenewal.turns.end(params.jobId)) {
            clear()
            if (started.isNotEmpty()) begin()
        }
        return params.jobId == AlarmRenewal.REGULAR
    }

    override fun onDestroy() {
        if (started.isNotEmpty()) clear()
        for (job in started.keys) AlarmRenewal.turns.end(job)
        started.clear()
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
