package expo.modules.lifealarm

import android.Manifest
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.PowerManager
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.Date
import java.util.concurrent.Executors

internal const val ALARM = "alarm"
internal const val REMINDER = "notification"
internal const val FIRED = "life.alarm.FIRED"
internal const val RESUME_RINGING = "life.alarm.RESUME"
internal const val LOG_TAG = "LifeAlarms"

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

internal object AlarmDiagnostics {
    private fun prefs(context: Context) = context.createDeviceProtectedStorageContext()
        .getSharedPreferences("life_alarm_diagnostics", Context.MODE_PRIVATE)

    private inline fun record(context: Context, write: (SharedPreferences) -> Unit) {
        try { write(prefs(context)) }
        catch (error: RuntimeException) { Log.w(LOG_TAG, "Não foi possível registrar o diagnóstico.", error) }
    }

    fun armed(context: Context, at: Long?) = record(context) { saved ->
        if (saved.getLong("armedFor", 0) == (at ?: 0)) return@record
        val edit = saved.edit().putLong("armedFor", at ?: 0)
        if (at != null) edit.putLong("lastArmedFor", at)
        edit.apply()
    }

    fun mark(context: Context, stage: String) = record(context) { saved ->
        saved.edit().putLong(stage, System.currentTimeMillis()).apply()
    }

    fun markOnce(context: Context, key: String, stage: String) = record(context) { saved ->
        if (saved.getString("turn", null) == key && !saved.contains(stage)) {
            saved.edit().putLong(stage, System.currentTimeMillis()).apply()
        }
    }

    fun beginTurn(context: Context, key: String) = record(context) { saved ->
        // Keep the evidence if Android restores the same turn after killing the process.
        if (saved.getString("turn", null) == key) return@record
        saved.edit().putString("turn", key).remove("ringingAt").remove("audioAt").remove("vibrationAt")
            .remove("screenAt").remove("activityCreatedAt").remove("screenRequestAt").remove("automaticScreenAt").remove("directRequestAt").remove("directScreenAt")
            .remove("screenConditions").remove("failureAt").remove("failure").apply()
    }

    fun screenRequest(context: Context, conditions: String) = record(context) { saved ->
        saved.edit().putLong("screenRequestAt", System.currentTimeMillis()).putString("screenConditions", conditions).apply()
    }

    fun note(context: Context, message: String) = record(context) { saved ->
        saved.edit().putLong("failureAt", System.currentTimeMillis()).putString("failure", message).apply()
    }

    fun failure(context: Context, stage: String, error: Throwable) {
        Log.w(LOG_TAG, stage, error)
        note(context, "$stage · ${error.javaClass.simpleName}")
    }

    @Volatile private var watchingCrashes = false

    // The alarm screen and service share one process, so a crash in either one
    // silences the turn without reaching any catch block. Keep that evidence.
    fun recordCrashes(context: Context) {
        if (watchingCrashes) return
        watchingCrashes = true
        val app = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                val cause = generateSequence(error) { it.cause }.last()
                val place = generateSequence(error) { it.cause }.flatMap { it.stackTrace.asSequence() }
                    .firstOrNull { it.className.startsWith("expo.modules.lifealarm.") }
                    ?.let { "${it.className.substringAfterLast('.')}.${it.methodName} · " }.orEmpty()
                // The process is about to die: write synchronously.
                prefs(app).edit().putLong("failureAt", System.currentTimeMillis())
                    .putString("failure", "Falha fatal · $place${cause.javaClass.simpleName}").commit()
            } catch (_: Throwable) {
            }
            previous?.uncaughtException(thread, error)
        }
    }

    fun read(context: Context): Map<String, Any> {
        val saved = prefs(context)
        return buildMap {
            for (key in listOf("armedFor", "lastArmedFor", "receivedAt", "serviceAt", "ringingAt", "audioAt", "vibrationAt", "screenAt", "activityCreatedAt", "screenRequestAt", "automaticScreenAt", "directRequestAt", "directScreenAt", "failureAt")) {
                saved.getLong(key, 0).takeIf { it > 0 }?.let { put(key, it.toDouble()) }
            }
            saved.getString("screenConditions", null)?.let { put("screenConditions", it) }
            saved.getString("failure", null)?.let { put("failure", it) }
        }
    }
}

internal object AlarmQueue {
    private const val QUEUE = "life_alarm_queue"
    private const val LEGACY_QUEUE = "vida_alarm_queue"
    private const val RETRY = 15_000L
    /** The installation and the device's start whose notifications were already brought back. */
    private const val RESTORED_FOR = "noticesRestoredOnce"
    private var cached: AlarmTurns? = null

    private fun prefs(c: Context, name: String = QUEUE) =
        c.createDeviceProtectedStorageContext().getSharedPreferences(name, Context.MODE_PRIVATE)
    private fun details(c: Context, name: String = QUEUE) =
        c.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)
    fun unlocked(c: Context) = c.getSystemService(UserManager::class.java).isUserUnlocked

    private fun sourcePresentationKey(job: JSONObject) = "${job.getString("source")}:${job.optString("mode")}:${job.has("alarmAt")}"

    private fun presentationKey(job: JSONObject) =
        if (job.optString("mode") == REMINDER && !job.has("alarmAt")) "event:${job.getString("id")}"
        else sourcePresentationKey(job)

    private fun updatePresentation(c: Context, jobs: List<JSONObject>) {
        val updated = JSONObject()
        for (job in jobs) {
            val item = JSONObject().put("title", job.optString("title"))
            job.optString("group").takeIf { it.isNotEmpty() }?.let { item.put("group", it) }
            job.optString("toneUri").takeIf { it.isNotEmpty() }?.let { item.put("toneUri", it) }
            job.optJSONObject("reminder")?.let { item.put("reminder", it) }
            job.optJSONObject("quickAlarm")?.let { item.put("quickAlarm", it) }
            updated.put(presentationKey(job), item)
        }
        check(details(c).edit().putString("presentation", updated.toString()).commit())
    }

    private fun presentation(c: Context) =
        if (unlocked(c)) JSONObject(details(c).getString("presentation", null)
            ?: details(c, LEGACY_QUEUE).getString("presentation", "{}") ?: "{}") else JSONObject()

    private fun withPresentation(job: JSONObject, saved: JSONObject): JSONObject {
        val presentation = saved.optJSONObject(presentationKey(job))
            ?: saved.optJSONObject(sourcePresentationKey(job)) ?: return job
        return JSONObject(job.toString()).apply {
            presentation.optString("title").takeIf { it.isNotEmpty() }?.let { put("title", it) }
            presentation.optString("group").takeIf { it.isNotEmpty() }?.let { put("group", it) }
            presentation.optString("toneUri").takeIf { it.isNotEmpty() }?.let { put("toneUri", it) }
            presentation.optJSONObject("reminder")?.let { put("reminder", it) }
            presentation.optJSONObject("quickAlarm")?.let { put("quickAlarm", it) }
        }
    }

    private fun withoutPresentation(job: JSONObject) = JSONObject(job.toString()).apply {
        remove("title")
        // The alarm group is the user's own text, as the title.
        remove("group")
        remove("toneUri")
        remove("reminder")
        // Used only to draw the event notification; it can hold the address of the user's tone.
        remove("quickAlarm")
    }

    private fun state(c: Context): AlarmTurns = cached ?: readState(c).also { if (unlocked(c)) cached = it }

    private fun readState(c: Context): AlarmTurns {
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
        if (!prefs(c).edit().putString("state", state.encode().toString()).commit()) {
            cached = null
            error("Não foi possível gravar a fila de alertas.")
        }
    }

    private fun operation(c: Context, mode: String, recovery: Boolean = false) = PendingIntent.getBroadcast(c, (if (mode == ALARM) 50 else 51) + if (recovery) 10 else 0,
        Intent(c, AlarmReceiver::class.java).setAction(FIRED).putExtra("mode", mode).apply {
            if (mode == ALARM) addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
        }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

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
    // "Appear on top" is the only grant that lets a background app open its
    // own alarm screen when System UI keeps the full-screen intent as a banner.
    fun canOpenOverApps(c: Context) = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c)
    fun status(c: Context): Map<String, Boolean> {
        ensureChannels(c)
        val n = notify(c)
        val alarmImportance = if (Build.VERSION.SDK_INT < 26) NotificationManager.IMPORTANCE_HIGH
            else n.getNotificationChannel(channel(c, ALARM))?.importance ?: NotificationManager.IMPORTANCE_NONE
        val reminderChannel = Build.VERSION.SDK_INT < 26 || (n.getNotificationChannel(channel(c, REMINDER))?.importance ?: 0) > 0
        return mapOf("exact" to exact(c.getSystemService(AlarmManager::class.java)), "notifications" to notes(c),
            "alarmChannel" to (alarmImportance > NotificationManager.IMPORTANCE_NONE),
            "alarmHeadsUp" to (alarmImportance >= NotificationManager.IMPORTANCE_HIGH), "reminderChannel" to reminderChannel,
            "backgroundAllowed" to (Build.VERSION.SDK_INT < 28 || !c.getSystemService(ActivityManager::class.java).isBackgroundRestricted),
            "fullScreen" to (Build.VERSION.SDK_INT < 34 || n.canUseFullScreenIntent()),
            "overlay" to canOpenOverApps(c),
            "bootReceiver" to (c.checkSelfPermission(Manifest.permission.RECEIVE_BOOT_COMPLETED) == PackageManager.PERMISSION_GRANTED))
    }

    fun ensureChannels(c: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = notify(c)
            val alarm = channel(c, ALARM)
            val reminder = channel(c, REMINDER)
            if (manager.getNotificationChannel(alarm) == null) manager.createNotificationChannel(NotificationChannel(alarm, "Despertadores", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            })
            if (manager.getNotificationChannel(reminder) == null)
                manager.createNotificationChannel(NotificationChannel(reminder, "Lembretes da agenda", NotificationManager.IMPORTANCE_DEFAULT))
        }
    }
    @Synchronized fun replace(c: Context, incoming: JSONArray, signatures: JSONObject, pauses: JSONObject, generatedAt: Long, renewAt: Long) {
        val state = state(c)
        val jobs = objects(incoming)
        state.replace(jobs.map(::withoutPresentation), signatures, pauses, generatedAt, renewAt)
        cached = null
        // Preserve labels for active/snoozed items whose occurrence is already in the past.
        val keys = jobs.map(::presentationKey).toHashSet()
        val saved = presentation(c)
        updatePresentation(c, state.jobs.filter { presentationKey(it) !in keys }.map { withPresentation(it, saved) } + jobs)
        persist(c, state)
        cached = state
        // Schedule the renewal first: a refused alarm must not leave the plan without its next refresh.
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime)
        arm(c, state, strict = true)
        AlarmNotices.reconcile(c, state)
    }

    @Synchronized fun rearm(c: Context) {
        val state = state(c)
        arm(c, state)
        AlarmNotices.reconcile(c, state)
    }

    /** The notice of an alarm is due: it enters the group along with every other alarm of the next 2 hours. */
    @Synchronized fun deliverAlarmNotices(c: Context, reminders: List<JSONObject>) {
        val now = System.currentTimeMillis()
        val state = state(c)
        val entering = reminders.filter { it.optLong("alarmAt") > now }
            .mapNotNull { state.pendingAlarm(it.getString("id").removeSuffix(":notice"), it.getLong("alarmAt"), snoozed = false) }
        if (entering.isEmpty()) return
        val saved = presentation(c)
        AlarmNotices.show(c, (entering + state.upcoming(now)).distinct().map { withPresentation(it, saved) },
            entering.map { it.getString("id") }.toHashSet())
    }

    /**
     * The events already notified and still ahead, [due] ones included, for the group to be shown whole. They carry the
     * events' titles, so they stay in the storage that opens only after the first unlock.
     */
    @Synchronized fun noticedEvents(c: Context, due: List<JSONObject>): List<JSONObject> {
        if (!unlocked(c)) return emptyList()
        val known = objects(JSONArray(details(c).getString("events", "[]") ?: "[]"))
        val events = state(c).noticedEvents(known + due, System.currentTimeMillis())
        details(c).edit().putString("events", JSONArray(events).toString()).apply()
        return events
    }

    /** "Dispensar" or "Desativar" in the app. */
    @Synchronized fun dismiss(c: Context, source: String, at: Long): Boolean {
        val state = state(c)
        if (!state.dismissWaiting(source, at, System.currentTimeMillis())) return false
        settle(c, state, entered = false)
        return true
    }

    @Synchronized fun dismissNotice(c: Context, id: String, at: Long, snoozed: Boolean) {
        val state = state(c)
        if (state.dismissPending(id, at, snoozed, System.currentTimeMillis())) {
            persist(c, state)
            arm(c, state)
        }
        AlarmNotices.cancel(c, id, at, snoozed)
    }

    /**
     * Android drops the app's notifications when it is updated or reinstalled, and on a restart: brings back, in silence,
     * the snoozes, the upcoming alarms already notified and the events already notified. Events carry their titles, so
     * they come back only after the first unlock.
     */
    private fun restoreNotices(c: Context) {
        val state = state(c)
        val saved = presentation(c)
        val now = System.currentTimeMillis()
        AlarmNotices.show(c, (state.snoozes(now) + state.noticedUpcoming(now)).map { withPresentation(it, saved) })
        if (unlocked(c)) EventReminders.complete(c, emptyList())
        NoticeGroups.sync(c)
    }

    /**
     * Once for each installation and each start of the device: the first of the system's broadcast or the app's opening
     * brings the notifications back. Opening the app again does nothing, even though Android 15 announces a start of the
     * device to an app opened after its process ended. Before the first unlock the events wait, so that counts apart.
     */
    @Synchronized fun restoreNoticesOnce(c: Context) {
        val installed = runCatching { c.packageManager.getPackageInfo(c.packageName, 0).lastUpdateTime }.getOrNull() ?: return
        val starts = Settings.Global.getInt(c.contentResolver, Settings.Global.BOOT_COUNT, 0)
        val moment = "$installed:$starts:${unlocked(c)}"
        if (prefs(c).getString(RESTORED_FOR, null) == moment) return
        restoreNotices(c)
        prefs(c).edit().putString(RESTORED_FOR, moment).apply()
    }

    private fun showSnoozes(c: Context, state: AlarmTurns) {
        val saved = presentation(c)
        AlarmNotices.show(c, state.snoozes(System.currentTimeMillis()).map { withPresentation(it, saved) })
    }

    private fun arm(c: Context, state: AlarmTurns, strict: Boolean = false) {
        val manager = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        val status = status(c)
        // In strict mode the first refusal is reported, but only after every mode was armed or cleared.
        var failure: SecurityException? = null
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
                if (mode == ALARM && !allowed) AlarmDiagnostics.armed(c, null)
                if (strict && !allowed && (scheduled != null || pending.isNotEmpty())) {
                    val refused = SecurityException("O Android não permite armar este alerta.")
                    if (mode == ALARM) AlarmDiagnostics.failure(c, "Agendamento", refused)
                    failure = failure ?: refused
                }
                if (scheduled == null || !allowed) {
                    manager.cancel(intent)
                    if (mode == ALARM) AlarmDiagnostics.armed(c, null)
                } else {
                    val time = maxOf(now + 250, scheduled)
                    if (mode == ALARM) {
                        manager.setAlarmClock(AlarmManager.AlarmClockInfo(time, launch(c) ?: intent), intent)
                        AlarmDiagnostics.armed(c, time)
                    } else if (canExact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, intent)
                    else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, intent)
                }
                if (recovery == Long.MAX_VALUE || !allowed) manager.cancel(retryIntent)
                else if (canExact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, recovery, retryIntent)
                else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, recovery, retryIntent)
            } catch (error: SecurityException) {
                if (mode == ALARM) AlarmDiagnostics.failure(c, "Agendamento", error)
                if (strict) failure = failure ?: error
                Log.w(LOG_TAG, "A permissão mudou ao armar o alerta.", error)
            }
        }
        failure?.let { throw it }
    }

    @Synchronized fun collect(c: Context, mode: String): List<JSONObject> {
        val state = state(c)
        if (state.collect(mode, System.currentTimeMillis())) persist(c, state)
        arm(c, state)
        val saved = presentation(c)
        return state.waiting(mode).map { withPresentation(it, saved) }
    }

    @Synchronized fun activeForScreen(c: Context, key: String): RingingAlarm? =
        state(c).activeForScreen(key, System.currentTimeMillis())?.let { RingingAlarm(withPresentation(it, presentation(c))) }

    @Synchronized fun next(c: Context): RingingAlarm? {
        val state = state(c)
        val now = System.currentTimeMillis()
        val collected = state.collect(ALARM, now)
        val job = state.selectAlarm(now)
        if (collected || job != null) persist(c, state)
        if (job == null) { arm(c, state); return null }
        arm(c, state)
        AlarmNotices.cancel(c, job.getString("id"), job.getLong("at"), job.optBoolean("snoozed"))
        return RingingAlarm(withPresentation(job, presentation(c)))
    }

    @Synchronized fun presented(c: Context, job: JSONObject) {
        val state = state(c)
        if (!state.presented(job)) return
        persist(c, state)
        arm(c, state)
    }

    @Synchronized fun finish(c: Context, job: JSONObject, snooze: Boolean = false, chosen: Int? = null): AlarmFinish? {
        val state = state(c)
        val finished = state.finish(job, System.currentTimeMillis(), snooze, chosen) ?: return null
        settle(c, state, entered = snooze)
        return finished
    }

    /**
     * Snoozes the ringing alarm and the queued ones: the volume keys leave those with their own tone, [everyTone] does not.
     * [chosen]: a longer snooze the user picked for all of them.
     */
    @Synchronized fun snoozeAll(c: Context, job: JSONObject, everyTone: Boolean, chosen: Int? = null): List<AlarmFinish> {
        val state = state(c)
        val finished = state.snoozeAll(job, System.currentTimeMillis(), everyTone, chosen)
        if (finished.isEmpty()) return finished
        settle(c, state)
        val saved = presentation(c)
        return finished.map { turn -> turn.copy(job = turn.job?.let { withPresentation(it, saved) }) }
    }

    /** How many alarms are in the queue, counting the one that rings. */
    @Synchronized fun queued(c: Context) = state(c).waiting(ALARM).size

    /** When each snoozed alarm returns. */
    @Synchronized fun returns(c: Context): Map<String, Long> =
        state(c).snoozes(System.currentTimeMillis()).filter { !it.has(POSTPONED) }.associate { it.getString("source") to it.getLong("at") }

    /** Postpones an upcoming alarm from its notification or from the app. */
    @Synchronized fun postpone(c: Context, source: String, at: Long, minutes: Int): Boolean {
        val state = state(c)
        state.postpone(source, at, minutes, System.currentTimeMillis()) ?: return false
        settle(c, state)
        return true
    }

    /** [entered]: an alarm was snoozed, postponed or pushed later, so the group of snoozes is shown whole, with the new times. */
    private fun settle(c: Context, state: AlarmTurns, entered: Boolean = true) {
        persist(c, state)
        arm(c, state)
        AlarmNotices.reconcile(c, state)
        if (entered) showSnoozes(c, state)
    }

    @Synchronized fun quickChoices(c: Context, start: Long) = state(c).quickChoices(start, System.currentTimeMillis())

    /** Creates the alarm asked for by an event notification's button; it rings even if the app is never opened. */
    @Synchronized fun addQuickAlarm(c: Context, event: JSONObject, start: Long, minutes: Int) {
        val template = event.optJSONObject("quickAlarm") ?: return
        val state = state(c)
        val job = state.addQuick(event.getString("source"), start, minutes, template, System.currentTimeMillis()) ?: return
        if (unlocked(c)) {
            // The title and tone stay out of the storage read before the first unlock.
            val saved = presentation(c)
            saved.put(presentationKey(job), JSONObject().put("title", event.optString("title")).apply {
                template.optString("toneUri").takeIf { it.isNotEmpty() }?.let { put("toneUri", it) }
            })
            check(details(c).edit().putString("presentation", saved.toString()).commit())
        }
        persist(c, state)
        arm(c, state)
    }

    @Synchronized fun quickRequests(c: Context): List<Map<String, Any>> = state(c).quickRequests().map {
        mapOf("key" to it.getString("key"), "event" to it.getString("event"), "start" to it.getLong("start").toDouble(),
            "minutes" to it.getInt("minutes"), "at" to it.getLong("at").toDouble())
    }

    @Synchronized fun acknowledgeQuickAlarms(c: Context, keys: List<String>) {
        val state = state(c)
        if (!state.acknowledgeQuick(keys.toHashSet())) return
        persist(c, state)
        arm(c, state)
    }

    /** The snoozes returning together at [at] (every one, without it) return [minutes] later; the queue's notice follows. */
    @Synchronized fun extendSnoozes(c: Context, minutes: Int, at: Long? = null) {
        val state = state(c)
        if (!state.extendSnoozes(minutes, System.currentTimeMillis(), at)) return
        // Updated before the reconciliation, which would take it for a notice whose snoozes are gone.
        if (at != null) AlarmNotices.moveQueueNotice(c, at, at + minutes * 60_000L, snoozedAt(c, state, at + minutes * 60_000L))
        settle(c, state)
    }

    /** The snoozes, with their titles, that return at [at]. */
    private fun snoozedAt(c: Context, state: AlarmTurns, at: Long): List<JSONObject> {
        val saved = presentation(c)
        return state.snoozes(System.currentTimeMillis()).filter { it.getLong("at") == at && !it.has(POSTPONED) }.map { withPresentation(it, saved) }
    }

    /** The list after the whole queue snoozed: these alarms snooze again from now, for [minutes] or each one's own snooze. */
    @Synchronized fun resnooze(c: Context, sources: Set<String>, minutes: Int?): Boolean {
        val state = state(c)
        if (!state.resnooze(sources, minutes, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    @Synchronized fun dismissals(c: Context): List<Map<String, Any>> = state(c).dismissals().map {
        mapOf("source" to it.getString("source"), "at" to it.getLong("at").toDouble(),
            "dismissedAt" to it.getLong("dismissedAt").toDouble(), "how" to it.optString("how"))
    }

    @Synchronized fun dispensed(c: Context): List<Map<String, Any>> =
        state(c).dispensed(System.currentTimeMillis()).map { mapOf("source" to it.getString("source"), "at" to it.getLong("at").toDouble()) }

    @Synchronized fun restoreDispensed(c: Context, source: String) {
        val state = state(c)
        if (state.restoreDispensed(source, System.currentTimeMillis())) persist(c, state)
    }

    @Synchronized fun snoozes(c: Context): List<Map<String, Any>> =
        state(c).snoozes(System.currentTimeMillis()).map { job ->
            buildMap {
                put("source", job.getString("source"))
                put("at", job.getLong("at").toDouble())
                if (job.has(POSTPONED)) put(POSTPONED, job.getLong(POSTPONED).toDouble())
            }
        }

    @Synchronized fun cancelSnooze(c: Context, source: String): Boolean {
        val state = state(c)
        if (!state.cancelSnooze(source, System.currentTimeMillis())) return false
        persist(c, state)
        arm(c, state)
        AlarmNotices.reconcile(c, state)
        return true
    }

    @Synchronized fun finishReminders(c: Context, jobs: List<JSONObject>) {
        val state = state(c)
        if (!state.finishReminders(jobs, System.currentTimeMillis())) return
        persist(c, state)
        arm(c, state)
    }

    @Synchronized fun scheduleRenewal(c: Context, urgent: Boolean = false) {
        val state = state(c)
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime, urgent)
    }

}

class AlarmReceiver : BroadcastReceiver() {
    companion object {
        private val worker = Executors.newSingleThreadExecutor()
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
                val at = intent.getLongExtra("at", 0L).takeIf { it > 0 }
                if (minutes > 0) inBackground { AlarmQueue.extendSnoozes(context, minutes, at) }
            }
            POSTPONE_ALARM -> {
                val source = intent.getStringExtra("source") ?: return
                val at = intent.getLongExtra("at", 0L)
                val minutes = intent.getIntExtra("minutes", 0)
                inBackground { AlarmQueue.postpone(context, source, at, minutes) }
            }
            FIRED -> if (intent.getStringExtra("mode") == REMINDER) inBackground { deliverReminders(context) }
            NOTICE_CLEANUP -> inBackground { NoticeGroups.sync(context) }
            else -> inBackground {
                AlarmQueue.rearm(context)
                if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
                    intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) AlarmQueue.restoreNoticesOnce(context)
                if (AlarmQueue.unlocked(context)) AlarmQueue.scheduleRenewal(context, urgent = true)
            }
        }
    }

    private fun inBackground(block: () -> Unit) {
        val result = goAsync()
        worker.execute {
            try { block() }
            catch (error: RuntimeException) { Log.e(LOG_TAG, "Falha ao processar alertas.", error) }
            finally { result.finish() }
        }
    }

    private fun deliverReminders(context: Context) {
        val status = AlarmQueue.status(context)
        if (status["notifications"] != true || status["reminderChannel"] != true) return
        val due = AlarmQueue.collect(context, REMINDER)
        val delivered = mutableListOf<JSONObject>()
        try {
            val (notices, events) = due.partition { it.optLong("alarmAt") > 0 }
            AlarmQueue.deliverAlarmNotices(context, notices)
            delivered.addAll(notices)
            for (job in events) {
                EventReminders.post(context, job)
                delivered.add(job)
            }
            if (events.isNotEmpty()) EventReminders.complete(context, events)
        } finally {
            AlarmQueue.finishReminders(context, delivered)
            NoticeGroups.sync(context)
        }
    }
}
