package expo.modules.lifealarm

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

internal const val ALARM = "alarm"
internal const val REMINDER = "notification"
internal const val FIRED = "life.alarm.FIRED"
internal const val RESUME_RINGING = "life.alarm.RESUME"
internal const val LOG_TAG = "LifeAlarms"

/**
 * The alerts waiting to go out: every change goes through here, is saved and arms Android's next alarm. The rules of the
 * queue itself are in [AlarmTurns], which knows nothing about Android.
 */
internal object AlarmQueue {
    /** The installation and the device's start whose notifications were already brought back. */
    private const val RESTORED_FOR = "noticesRestoredOnce"
    /** The installation whose event notifications were already brought back. */
    private const val EVENTS_RESTORED_FOR = "eventsRestoredFor"
    private var cached: AlarmTurns? = null
    /** Whether the service is alive with a turn: after a restart of the phone, or if the process ended, there is none. */
    private val ringing get() = RingScreen.alarm != null

    /** When the Life was first installed on this phone: updates do not change it. */
    private var installation = 0L

    private fun state(c: Context): AlarmTurns {
        val state = cached ?: readState(c).also { if (AlarmSystem.unlocked(c)) cached = it }
        if (installation == 0L) installation = c.packageManager.getPackageInfo(c.packageName, 0).firstInstallTime
        // Before anything else: Android may ring what a change of the clock jumped over before it tells of the change.
        if (state.followClock(installation, AlarmSystem.starts(c), SystemClock.elapsedRealtime(), System.currentTimeMillis())) persist(c, state, strict = false)
        return state
    }

    private fun readState(c: Context): AlarmTurns {
        val saved = AlarmStorage.plan(c).getString("state", null)
        if (saved != null) return AlarmTurns(JSONObject(saved))
        val oldState = AlarmStorage.plan(c, AlarmStorage.LEGACY).getString("state", null)
        if (oldState != null) return AlarmTurns(JSONObject(oldState)).also { persist(c, it, strict = false) }
        if (!AlarmSystem.unlocked(c)) return AlarmTurns()
        val legacy = AlarmStorage.details(c, AlarmStorage.LEGACY)
        val jobs = objects(JSONArray(legacy.getString("jobs", "[]") ?: "[]"))
        val signatures = JSONObject()
        (jobs.map { it.getString("source") } + legacy.getStringSet("sources", emptySet()).orEmpty())
            .forEach { signatures.put(it, "") }
        val initial = AlarmTurns(JSONObject().put("jobs", JSONArray(jobs.map(AlarmPresentation::strip)))
            .put("pauses", JSONObject(legacy.getString("pauses", "{}") ?: "{}")).put("signatures", signatures))
        if (jobs.isNotEmpty()) AlarmPresentation.save(c, jobs)
        persist(c, initial, strict = false)
        return initial
    }

    /**
     * Keeps the queue for when the process ends. With no room left, Android still holds the new one in memory, and what rings
     * goes on with it: silence would be worse. In strict mode whoever asked for the change is told, and nothing of it stays.
     */
    private fun persist(c: Context, state: AlarmTurns, strict: Boolean = true) {
        val plan = AlarmStorage.plan(c)
        val before = plan.getString("state", null)
        if (plan.edit().putString("state", state.encode().toString()).commit()) return
        val error = IllegalStateException("Não foi possível gravar a fila de alertas.")
        if (!strict) return AlarmDiagnostics.failure(c, "Gravação da fila", error)
        plan.edit().putString("state", before).apply()
        cached = null
        throw error
    }

    /** These alerts with the user's own texts back. */
    private fun titled(c: Context, jobs: List<JSONObject>): List<JSONObject> {
        if (jobs.isEmpty()) return jobs
        val saved = AlarmPresentation.read(c)
        return jobs.map { AlarmPresentation.restore(it, saved) }
    }

    private fun operation(c: Context, mode: String, recovery: Boolean = false) = PendingIntent.getBroadcast(c, (if (mode == ALARM) 50 else 51) + if (recovery) 10 else 0,
        Intent(c, AlarmReceiver::class.java).setAction(FIRED).putExtra("mode", mode).apply {
            if (mode == ALARM) addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
        }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    @Synchronized fun replace(c: Context, incoming: JSONArray, signatures: JSONObject, pauses: JSONObject, generatedAt: Long, renewAt: Long, verdicts: JSONObject) {
        val state = state(c)
        // An occurrence now apart from its series brings its texts with the ring it takes over: the plan has only what is to come.
        val apart = verdicts.keys().asSequence().toList().mapNotNull(verdicts::optJSONObject)
        val jobs = objects(incoming)
        state.replace(jobs.map(AlarmPresentation::strip), signatures, pauses, generatedAt, renewAt, verdicts)
        cached = null
        // Preserve labels for active/snoozed items whose occurrence is already in the past.
        val named = apart + jobs
        val keys = named.map(AlarmPresentation::keyOf).toHashSet()
        val kept = (state.jobs + state.undoable()).filter { AlarmPresentation.keyOf(it) !in keys }
        AlarmPresentation.save(c, titled(c, kept) + named)
        val shown = state.enterGroups(System.currentTimeMillis())
        persist(c, state)
        cached = state
        // Schedule the renewal first: a refused alarm must not leave the plan without its next refresh.
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime)
        arm(c, state, strict = true)
        reconcile(c, state)
        showNotices(c, state, shown)
        renameNotices(c, state)
    }

    @Synchronized fun rearm(c: Context) {
        val state = state(c)
        arm(c, state)
        reconcile(c, state)
        // With another clock, others may be the ones in silence.
        if (state.quiet != null) renameNotices(c, state)
    }

    private fun silenced(state: AlarmTurns, jobs: List<JSONObject>) = jobs.filter(state::silenced).map { it.getString("id") }.toHashSet()

    private fun showNotices(c: Context, state: AlarmTurns, jobs: List<JSONObject>, entering: Set<String> = emptySet()) =
        AlarmNotices.show(c, titled(c, jobs), silenced(state, jobs), entering)

    private fun renameNotices(c: Context, state: AlarmTurns) {
        val ahead = state.ahead(System.currentTimeMillis())
        AlarmNotices.rename(c, titled(c, ahead), silenced(state, ahead))
    }

    /** The notice of an alarm is due or another one changes groups: the group it enters is shown whole. */
    @Synchronized fun deliverAlarmNotices(c: Context, reminders: List<JSONObject>) {
        val now = System.currentTimeMillis()
        val state = state(c)
        val entering = reminders.filter { it.optLong("alarmAt") > now }
            .mapNotNull { state.pendingAlarm(it.getString("id").removeSuffix(":notice"), it.getLong("alarmAt"), snoozed = false) }
        val shown = state.enterGroups(now, entering.map { it.getString("id") }.toHashSet())
        persist(c, state, strict = false)
        arm(c, state)
        // While "Não perturbe" is on for them, their notices make no sound either, also for one that rings after its end.
        showNotices(c, state, shown, entering.filterNot(state::marked).map { it.getString("id") }.toHashSet())
    }

    /**
     * The events already notified and still ahead, remembering the [due] ones, so that they can be brought back. They carry
     * the events' titles, so they stay in the storage that opens only after the first unlock.
     */
    @Synchronized fun noticedEvents(c: Context, due: List<JSONObject> = emptyList()): List<JSONObject> {
        if (!AlarmSystem.unlocked(c)) return emptyList()
        val known = objects(JSONArray(AlarmStorage.details(c).getString("events", "[]") ?: "[]"))
        val events = state(c).noticedEvents(known + due, System.currentTimeMillis())
        AlarmStorage.details(c).edit().putString("events", JSONArray(events).toString()).apply()
        return events
    }

    /** Events notified before, now with other texts or another end ([changed], by their notification): they come back as they are now. */
    @Synchronized fun updateEvents(c: Context, changed: Map<String, JSONObject>) {
        if (changed.isEmpty() || !AlarmSystem.unlocked(c)) return
        val known = objects(JSONArray(AlarmStorage.details(c).getString("events", "[]") ?: "[]"))
        val state = state(c)
        val events = known.map { job -> changed[eventTag(job)]?.let(state::signed) ?: job }
        AlarmStorage.details(c).edit().putString("events", JSONArray(events).toString()).apply()
    }

    /** "Dispensar" or "Desativar" in the app. */
    @Synchronized fun dismiss(c: Context, source: String, at: Long): Boolean {
        val state = state(c)
        if (!state.dismissWaiting(source, at, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    /** "Desfazer" in the app: the ring turned off just before waits again, with the notification it had. */
    @Synchronized fun undoDismissal(c: Context, source: String, at: Long): Boolean {
        val state = state(c)
        val job = state.undoDismissal(source, at, System.currentTimeMillis())
        settle(c, state)
        return job != null
    }

    @Synchronized fun dismissNotice(c: Context, id: String, at: Long, snoozed: Boolean) {
        val state = state(c)
        if (state.dismissPending(id, at, snoozed, System.currentTimeMillis())) {
            persist(c, state)
            arm(c, state)
            followQueueNotice(c, state)
        }
        AlarmNotices.cancel(c, id, at, snoozed)
    }

    /**
     * Android drops the app's notifications when it is updated or reinstalled, and on a restart: brings back, in silence,
     * the alarms of the next 2 hours that are in the notifications. The events wait for [restoreEventsOnce].
     */
    private fun restoreNotices(c: Context) {
        val state = state(c)
        AlarmNotices.removeOldChannel(c)
        state.forgetGroups()
        val shown = state.enterGroups(System.currentTimeMillis())
        persist(c, state, strict = false)
        showNotices(c, state, shown)
        followQueueNotice(c, state, dropped = true)
        followQuietNotices(c, state)
        NoticeGroups.sync(c)
    }

    /**
     * Once for each installation and each start of the device: the first of the system's broadcast or the app's opening
     * brings the notifications back. Opening the app again does nothing, even though Android 15 announces a start of the
     * device to an app opened after its process ended. Before the first unlock the alarms have no title, so that counts apart.
     */
    @Synchronized fun restoreNoticesOnce(c: Context) {
        val installed = installedAt(c) ?: return
        val moment = "$installed:${AlarmSystem.starts(c)}:${AlarmSystem.unlocked(c)}"
        if (AlarmStorage.plan(c).getString(RESTORED_FOR, null) == moment) return
        restoreNotices(c)
        AlarmStorage.plan(c).edit().putString(RESTORED_FOR, moment).apply()
    }

    private fun installedAt(c: Context) = runCatching { c.packageManager.getPackageInfo(c.packageName, 0).lastUpdateTime }.getOrNull()

    /** The events already notified come back once for each installation, when the app has passed the permission check. */
    @Synchronized fun restoreEventsOnce(c: Context) {
        val installed = installedAt(c) ?: return
        if (AlarmStorage.plan(c).getLong(EVENTS_RESTORED_FOR, 0L) == installed) return
        EventReminders.restore(c)
        AlarmStorage.plan(c).edit().putLong(EVENTS_RESTORED_FOR, installed).apply()
    }

    private fun arm(c: Context, state: AlarmTurns, strict: Boolean = false) {
        val manager = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        // Every change of the queue and every moment of the clock comes by here.
        if (state.followQuiet(now)) {
            persist(c, state, strict = false)
            reconcile(c, state)
        }
        val status = AlarmSystem.status(c)
        val unlocked = AlarmSystem.unlocked(c)
        val accepted = status["notifications"] == true && status["alarmChannel"] == true && AlarmSystem.exact(manager)
        if (state.armed(accepted, now)) persist(c, state, strict = false)
        // In strict mode the first refusal is reported, but only after every mode was armed or cleared.
        var failure: SecurityException? = null
        for (mode in listOf(ALARM, REMINDER)) {
            val intent = operation(c, mode)
            // The notifications also change with the clock: a postponed alarm comes 2 hours before, and each one changes groups.
            val regroup = if (mode == REMINDER) state.nextGroupChange(now) else null
            val scheduled = state.nextDue(mode, now, unlocked)
            val retry = state.retryAt(mode, now, ringing)
            val retryIntent = operation(c, mode, recovery = true)
            val enabled = status["notifications"] == true && status[if (mode == ALARM) "alarmChannel" else "reminderChannel"] == true
            val canExact = AlarmSystem.exact(manager)
            try {
                val allowed = enabled && (mode != ALARM || canExact)
                if (mode == ALARM && !allowed) AlarmDiagnostics.armed(c, null)
                if (strict && !allowed && (scheduled != null || retry != null)) {
                    val refused = SecurityException("O Android não permite armar este alerta.")
                    if (mode == ALARM) AlarmDiagnostics.failure(c, "Agendamento", refused)
                    failure = failure ?: refused
                }
                val wake = listOfNotNull(scheduled, regroup).minOrNull()
                if (wake == null || !allowed) {
                    manager.cancel(intent)
                    if (mode == ALARM) AlarmDiagnostics.armed(c, null)
                } else {
                    val time = maxOf(now + 250, wake)
                    if (mode == ALARM) {
                        manager.setAlarmClock(AlarmManager.AlarmClockInfo(time, AlarmSystem.launch(c) ?: intent), intent)
                        AlarmDiagnostics.armed(c, time)
                    } else wake(manager, time, intent)
                }
                if (retry == null || !allowed) manager.cancel(retryIntent) else wake(manager, retry, retryIntent)
            } catch (error: SecurityException) {
                if (mode == ALARM) AlarmDiagnostics.failure(c, "Agendamento", error)
                if (strict) failure = failure ?: error
                Log.w(LOG_TAG, "A permissão mudou ao armar o alerta.", error)
            }
        }
        armQuiet(c, manager, state.nextQuiet(now).takeIf { status["notifications"] == true }, now)
        failure?.let { throw it }
    }

    private fun wake(manager: AlarmManager, at: Long, intent: PendingIntent) =
        if (AlarmSystem.exact(manager)) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)

    /** What "Não perturbe" has to do [at] a time without ringing: it is no alarm for Android, which shows the next one on the screen. */
    private fun armQuiet(c: Context, manager: AlarmManager, at: Long?, now: Long) {
        val turn = QuietNotices.turn(c)
        if (at == null) return manager.cancel(turn)
        try { wake(manager, maxOf(now + 250, at), turn) }
        catch (error: SecurityException) { Log.w(LOG_TAG, "A permissão mudou ao armar o Não perturbe.", error) }
    }

    /** Turns "Não perturbe" on, or changes it while on: what it keeps stops now, and what it no longer keeps rings now. */
    @Synchronized fun setQuiet(c: Context, next: Quiet): Boolean {
        val state = state(c)
        if (!state.setQuiet(next, System.currentTimeMillis())) return false
        settleQuiet(c, state)
        return true
    }

    /** Turns it off: what it kept rings now, even with no room left to keep the change. */
    @Synchronized fun endQuiet(c: Context) {
        val state = state(c)
        state.endQuiet(System.currentTimeMillis())
        settleQuiet(c, state, strict = false)
    }

    private fun settleQuiet(c: Context, state: AlarmTurns, strict: Boolean = true) {
        settle(c, state, strict)
        renameNotices(c, state)
        EventReminders.follow(c)
        // He is looking: what may ring again does not wait for the next try, which stays armed if Android refuses this.
        if (!ringing && state.waiting(ALARM).isNotEmpty()) Handler(Looper.getMainLooper()).post { RingStartup.open(c) }
    }

    /** "Não perturbe" as the app reads it, with what it keeps, or nothing while it is off. */
    @Synchronized fun quiet(c: Context): Map<String, Any>? {
        val state = state(c)
        val quiet = state.quiet?.takeUnless { it.over(System.currentTimeMillis()) } ?: return null
        return mapOf("standalone" to quiet.standalone, "agendas" to quiet.agendas, "except" to quiet.except.toList(), "domo" to quiet.domo.toList(),
            "until" to quiet.until.toDouble(), "kept" to titled(c, state.kept()).map {
                mapOf("source" to it.getString("source"), "title" to noticeTitle(it), "at" to it.getLong("at").toDouble())
            })
    }

    /** Whether "Não perturbe" keeps this turn, which rang until now. */
    @Synchronized fun keeps(c: Context, alarm: RingingAlarm) = state(c).kept().any { RingingAlarm(it).commandKey == alarm.commandKey }

    /** The notifications of "Não perturbe" say what it keeps now. */
    private fun followQuietNotices(c: Context, state: AlarmTurns) {
        if (!QuietNotices.follow(c, state.quiet, titled(c, state.kept()))) return
        state.keptShown()
        persist(c, state, strict = false)
    }

    @Synchronized fun collect(c: Context, mode: String): List<JSONObject> {
        val state = state(c)
        val changed = state.collect(mode, System.currentTimeMillis(), ringing, AlarmSystem.unlocked(c))
        if (changed) persist(c, state, strict = false)
        arm(c, state)
        if (changed && mode == ALARM) reconcile(c, state)
        return titled(c, state.waiting(mode))
    }

    /** If an alarm has its time by now, and is only waiting for Android to fire it. */
    @Synchronized fun dueNow(c: Context) = System.currentTimeMillis().let { now -> state(c).nextDue(ALARM, now, AlarmSystem.unlocked(c))?.let { it <= now } == true }

    @Synchronized fun activeForScreen(c: Context, key: String): RingingAlarm? =
        state(c).activeForScreen(key, System.currentTimeMillis())?.let { RingingAlarm(titled(c, listOf(it)).single()) }

    /** Whether this alarm of the queue still has its turn: it can end outside the ring screen. */
    @Synchronized fun rings(c: Context, alarm: RingingAlarm) = state(c).waiting(ALARM).any { RingingAlarm(it).commandKey == alarm.commandKey }

    @Synchronized fun next(c: Context): RingingAlarm? {
        val state = state(c)
        val now = System.currentTimeMillis()
        val collected = state.collect(ALARM, now, ringing)
        val job = state.selectAlarm(now)
        if (collected || job != null) persist(c, state, strict = false)
        arm(c, state)
        // One that rings does this once it is presented.
        if (collected && job == null) reconcile(c, state)
        return job?.let { RingingAlarm(titled(c, listOf(it)).single()) }
    }

    /** The alarm rings and has its notification: the notices of it and of the ones now behind it leave. */
    @Synchronized fun presented(c: Context, job: JSONObject) {
        val state = state(c)
        if (!state.presented(job)) return
        persist(c, state, strict = false)
        arm(c, state)
        reconcile(c, state)
    }

    @Synchronized fun finish(c: Context, job: JSONObject, snooze: Boolean = false, chosen: Int? = null, byUser: Boolean = true): AlarmFinish? {
        val state = state(c)
        val finished = state.finish(job, System.currentTimeMillis(), snooze, chosen, byUser) ?: return null
        settle(c, state, strict = false)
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
        settle(c, state, strict = false)
        val saved = AlarmPresentation.read(c)
        return finished.map { turn -> turn.copy(job = turn.job?.let { AlarmPresentation.restore(it, saved) }) }
    }

    /** How many alarms are in the queue, counting the one that rings. */
    @Synchronized fun queued(c: Context) = state(c).waiting(ALARM).size

    /** When each snoozed alarm returns. */
    @Synchronized fun returns(c: Context): Map<String, Long> =
        state(c).snoozes(System.currentTimeMillis()).filter { !it.has(POSTPONED) }.associate { it.getString("source") to it.getLong("at") }

    /** Takes an upcoming alarm to another time, from its notification or from the app. Only the panel holds its list of prices before it comes out. */
    @Synchronized fun move(c: Context, source: String, at: Long, to: Long): Boolean {
        val state = state(c)
        val now = System.currentTimeMillis()
        val list = source == domoSource(DOMO_LIST)
        if (list && !AirDomoWatch.canPutOff(c, to)) return false
        if (!list || state.domo(DOMO_LIST, now) != null) {
            if (!state.move(source, at, to, now)) return false
            settle(c, state)
        }
        if (list) AirDomoWatch.putOff(c, to)
        AirDomoWatch.askBeforeReturn(c)
        return true
    }

    /** "Reativar hoje": [job] comes from the app with its title and tone, which an alarm out of the plan no longer has here. */
    @Synchronized fun ringAgain(c: Context, job: JSONObject, at: Long): Boolean {
        val state = state(c)
        if (!state.ringAgain(AlarmPresentation.strip(job), at, System.currentTimeMillis())) return false
        AlarmPresentation.add(c, job, job.optString("title"), job.optString("toneUri"))
        settle(c, state)
        return true
    }

    /** The guests' cases of this [kind] [open] on the panel, each alarm with the title of those it speaks for (see [AlarmTurns.followCases]). */
    @Synchronized fun followCases(c: Context, kind: String, open: List<AttentionItem>, told: Set<String>, wake: Boolean) {
        val state = state(c)
        val now = System.currentTimeMillis()
        val changed = state.followCases(kind, open.map { caseKey(it.id) }, told.map(::caseKey).toSet(), wake, now)
        val renamed = if (!AlarmSystem.unlocked(c)) emptyList() else state.domos(kind, now).filter { job ->
            val title = domoTitle(open.filter { caseKey(it.id) in casesOf(job) })
            (titled(c, listOf(job)).single().optString("title") != title).also { if (it) AlarmPresentation.add(c, job, title, "") }
        }
        if (changed) settle(c, state, strict = false)
        // One put off for long is not in the notifications yet.
        showNotices(c, state, renamed.filter { it.getLong("at") - now <= UPCOMING_WINDOW })
        if (!changed && renamed.any { it.optBoolean(KEPT) }) followQuietNotices(c, state)
    }

    /**
     * The panel has something of this [kind] waiting, and [title] says what. Its alarm rings [now], as when something new
     * arrived, or if it was lost, as only the panel ends it; otherwise it goes on as it is, with the title of now. Put off
     * [until] a time, it waits for it instead.
     */
    @Synchronized fun callDomo(c: Context, kind: String, title: String, now: Boolean, until: Long? = null) {
        val state = state(c)
        val time = System.currentTimeMillis()
        val kept = state.domo(kind, time)
        val job = if (until != null) state.holdDomo(kind, until, time) else if (now || kept == null) state.ringDomo(kind, time) else null
        if (job == null) {
            if (kept == null || !AlarmSystem.unlocked(c) || titled(c, listOf(kept)).single().optString("title") == title) return
            AlarmPresentation.add(c, kept, title, "")
            if (kept.optBoolean(KEPT)) followQuietNotices(c, state) else showNotices(c, state, listOf(kept))
            return
        }
        if (AlarmSystem.unlocked(c)) AlarmPresentation.add(c, job, title, "")
        settle(c, state, strict = false)
    }

    /** Nothing of this [kind] waits anymore: its alarm leaves the queue, and stops if it rings. */
    @Synchronized fun endDomo(c: Context, kind: String) {
        val state = state(c)
        if (state.endDomo(kind)) settle(c, state, strict = false)
    }

    /** The panel's alarm of this [kind], waiting or ringing. */
    @Synchronized fun domo(c: Context, kind: String): JSONObject? = state(c).domo(kind, System.currentTimeMillis())

    /** The panel's alarms that wait to ring again, with their titles. */
    @Synchronized fun domoSnoozes(c: Context): List<JSONObject> = titled(c, state(c).snoozes(System.currentTimeMillis()).filter(::domoAlarm))

    @Synchronized fun reactivated(c: Context): List<String> = state(c).reactivated()

    /** After a change in the queue: an alarm that entered a group, as when it snoozed, shows that whole group. */
    private fun settle(c: Context, state: AlarmTurns, strict: Boolean = true) {
        val shown = state.enterGroups(System.currentTimeMillis())
        persist(c, state, strict)
        arm(c, state)
        reconcile(c, state)
        showNotices(c, state, shown)
    }

    @Synchronized fun quickChoices(c: Context, event: JSONObject, start: Long) = state(c).quickChoices(event, start, System.currentTimeMillis())

    /** Creates the alarm asked for by an event notification's button; it rings even if the app is never opened. */
    @Synchronized fun addQuickAlarm(c: Context, event: JSONObject, start: Long, minutes: Int) {
        val template = event.optJSONObject("quickAlarm") ?: return
        val state = state(c)
        val job = state.addQuick(event, start, minutes, template, System.currentTimeMillis()) ?: return
        if (AlarmSystem.unlocked(c)) AlarmPresentation.add(c, job, event.optString("title"), template.optString("toneUri"))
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
        // The notices of these copies leave with them: their buttons would no longer reach the alarm that rings.
        settle(c, state)
    }

    /** The queue's notice asked its alarms, which return at [at], to return [minutes] later; the notice follows. */
    @Synchronized fun extendSnoozes(c: Context, at: Long, minutes: Int) {
        val state = state(c)
        if (!state.extendSnoozes(at, minutes, System.currentTimeMillis())) return
        // Updated before the reconciliation, which would take it for a notice whose snoozes are gone.
        if (AlarmNotices.queueReturn(c) == at) followQueueNotice(c, state, at + minutes * 60_000L)
        settle(c, state)
    }

    /** The queue's notice says what [AlarmTurns.followQueue] tells of the alarms that return at [at], by the names they have now. */
    private fun followQueueNotice(c: Context, state: AlarmTurns, at: Long? = AlarmNotices.queueReturn(c), quiet: Boolean = true, dropped: Boolean = false) {
        val notice = state.followQueue(at, System.currentTimeMillis(), dropped) ?: return
        if (notice.changed) persist(c, state, strict = false)
        if (notice.rings.isEmpty()) AlarmNotices.cancelQueueNotice(c)
        // Just canceled, Android may still list it: it goes out again even if it says the same.
        else AlarmNotices.showQueueNotice(c, notice.at, titled(c, notice.rings), quiet, always = notice.back, silenced = notice.rings.all(state::silenced))
    }

    /** The whole queue snoozed from the notification of the ring, away from the alarm screen: its notice takes that place. */
    @Synchronized fun announceQueue(c: Context, at: Long) = followQueueNotice(c, state(c), at, quiet = false)

    /** The notices on screen speak only of the alarms still to come, and the one that rings, of those behind it now. */
    private fun reconcile(c: Context, state: AlarmTurns) {
        followQueueNotice(c, state)
        AlarmNotices.reconcile(c, state)
        followQuietNotices(c, state)
        RingScreen.followQueue(c)
    }

    /** The list after the whole queue snoozed: these alarms return later, by [minutes] or their own snooze. */
    @Synchronized fun resnooze(c: Context, sources: Set<String>, minutes: Int?): Boolean {
        val state = state(c)
        if (!state.resnooze(sources, minutes, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    /** The next rings, for the list after the queue (see [AlarmTurns.upcoming]). */
    @Synchronized fun upcoming(c: Context, shown: Set<Pair<String, Long>>): List<JSONObject> = titled(c, state(c).upcoming(shown, System.currentTimeMillis()))

    /** From that list, these rings go to later. */
    @Synchronized fun postpone(c: Context, rings: List<Pair<String, Long>>, minutes: Int?): Boolean {
        val state = state(c)
        if (!state.postpone(rings, minutes, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    /** From that list, only this ring is turned off: the repetition stays, and "Desfazer" brings it back. */
    @Synchronized fun dismissUpcoming(c: Context, job: JSONObject): Boolean {
        val state = state(c)
        if (!state.dismissPending(job.getString("id"), job.getLong("at"), job.optBoolean("snoozed"), System.currentTimeMillis(), undoable = true)) return false
        settle(c, state)
        return true
    }

    @Synchronized fun dismissals(c: Context): List<Map<String, Any>> = state(c).dismissals().map {
        mapOf("source" to it.getString("source"), "at" to it.getLong("at").toDouble(),
            "dismissedAt" to it.getLong("dismissedAt").toDouble(), "how" to it.optString("how"),
            OWN_TIME to it.optLong(OWN_TIME, it.getLong("at")).toDouble())
    }

    @Synchronized fun dispensed(c: Context): List<Map<String, Any>> =
        state(c).dispensed(System.currentTimeMillis()).map { mapOf("source" to it.getString("source"), "at" to it.getLong("at").toDouble()) }

    @Synchronized fun restoreDispensed(c: Context, source: String) {
        val state = state(c)
        if (state.restoreDispensed(source, System.currentTimeMillis())) persist(c, state)
    }

    @Synchronized fun dispenseAgain(c: Context, source: String, at: Long): Boolean {
        val state = state(c)
        if (!state.dispenseAgain(source, at, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    /** A ring as the app reads it. */
    private fun ringMap(job: JSONObject): Map<String, Any> = buildMap {
        put("source", job.getString("source"))
        put("at", job.getLong("at").toDouble())
        put("original", originalTime(job).toDouble())
        if (job.has(POSTPONED)) put(POSTPONED, job.getLong(POSTPONED).toDouble())
        if (job.optBoolean(AGAIN)) put(AGAIN, true)
        job.optString(ZONE).takeIf { it.isNotEmpty() }?.let { put(ZONE, it) }
    }

    @Synchronized fun snoozes(c: Context): List<Map<String, Any>> = state(c).snoozes(System.currentTimeMillis()).map(::ringMap)

    @Synchronized fun held(c: Context): List<Map<String, Any>> = state(c).held(System.currentTimeMillis()).map(::ringMap)

    @Synchronized fun heldMark(c: Context) = state(c).heldMark()

    @Synchronized fun cancelSnooze(c: Context, source: String): Boolean {
        val state = state(c)
        if (!state.cancelSnooze(source, System.currentTimeMillis())) return false
        settle(c, state)
        return true
    }

    @Synchronized fun finishReminders(c: Context, jobs: List<JSONObject>) {
        val state = state(c)
        if (!state.finishReminders(jobs, System.currentTimeMillis())) return
        persist(c, state, strict = false)
        arm(c, state)
    }

    @Synchronized fun scheduleRenewal(c: Context, urgent: Boolean = false) {
        val state = state(c)
        AlarmRenewal.update(c, state.needsRenewal, state.renewalTime, urgent)
    }
}
