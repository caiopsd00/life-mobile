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
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import android.text.format.DateFormat
import android.util.Log
import org.json.JSONObject
import java.util.Date
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread

/** Something the Air Domo panel says waits for the host. [sound]: which alarm calls him, or [NOTICE] for a plain notification. [until]: when he put it off to. */
internal data class AttentionItem(val id: String, val name: String, val reason: String, val text: String, val title: String = "", val sound: String = NOTICE, val until: Long? = null) {
    companion object { const val NOTICE = "aviso" }
}

/**
 * The alarm of the list of prices of the week, as the panel tells it also before it rings. [own]: the time of the list. [until]: when
 * he put it off to. [limit]: the latest he can.
 */
internal data class PriceList(val title: String, val text: String, val own: Long, val until: Long?, val limit: Long) {
    fun encode() = JSONObject().put("title", title).put("text", text).put("own", own).put("until", until ?: 0L).put("limit", limit).toString()
    companion object {
        fun of(json: JSONObject) = PriceList(json.optString("title"), json.optString("text"), json.optLong("own"), json.optLong("until").takeIf { it > 0L }, json.optLong("limit")).takeIf { it.own > 0L }
    }
}

/** What the panel says: the items that wait for the host, when to ask again, if it knows of one about to, and its next list of prices. [talking]: it is in the middle of a chat with a guest. */
internal data class PanelAnswer(val items: List<AttentionItem>, val askAt: Long? = null, val list: PriceList? = null, val talking: Boolean = false)

/** What to ring for one kind of item: nothing new, or the title of the alarm that speaks for all of them. */
internal fun domoTitle(items: List<AttentionItem>): String = items.singleOrNull()
    // The list is always the same alarm; the contact's name carries the stay after "Air Domo", which does not help who just woke up.
    ?.let { if (it.sound == DOMO_LIST) it.name else listOf(it.title, it.name.substringBefore(" Air Domo")).filter(String::isNotBlank).joinToString(" · ") }
    ?: "Air Domo · ${items.size} esperam você"

/**
 * Asks the Air Domo panel, through the private network, what waits for the host, and calls him once for each thing: an alarm
 * for what he has to approve, another for a payment, and a notification for what he only has to know. An alarm ends only
 * when the panel says nothing of it waits anymore. It asks every [PERIOD], or sooner when the panel says so, with an exact
 * alarm, which wakes the phone; asleep, Android may hold it for some more minutes. The periodic job is the net below: it
 * brings the exact alarm back if Android dropped it. Out of touch with the panel, it says so in a silent notification.
 */
internal object AirDomoWatch {
    const val CHECK = "life.air-domo.CHECK"
    private const val JOB_ID = 843
    private const val REQUEST = 844
    private const val PERIOD = 5 * 60_000L
    /** The least between two questions the panel asks for, and how soon one without an answer is repeated. */
    private const val SOON = 60_000L
    /** How long before a snooze returns the panel is asked if it still has to: more than the panel may take to answer. */
    private const val AHEAD = 30_000L
    private const val PREFS = "life.air-domo"
    private const val CHANNEL = "air-domo"
    private const val CONTACT_CHANNEL = "air-domo-contact"
    private const val CONTACT_TAG = "air-domo-contact"
    private const val NOTICE_TAG = "air-domo:"
    private val asking = ReentrantLock()
    /** Without an answer for this long there is nowhere to solve the case: its alarm waits in silence for the panel to be back. */
    private const val SILENCE = 15 * 60_000L
    private const val ANSWERED = "answeredAt"
    /** Without an answer for this long the host is told. */
    private const val OUT_OF_TOUCH = 5 * 60_000L
    /** How many questions in a row had no answer. */
    private const val FAILURES = "failures"
    /** The time without contact already told: closed by the user, its notification stays closed. */
    private const val TOLD = "outOfTouchTold"
    private const val NEXT = "nextAskAt"
    /** The question the panel asked for. */
    private const val HINTED = "hintedAt"
    /** The next list of prices, as last told. */
    private const val LIST = "priceList"
    /** When he put the list off to on this phone, until the panel takes it. Until then, this and not the panel's word counts. */
    private const val WISH = "listWish"
    /** Until when the list that waits is put off, as last known: gone from the panel before that time, he took it back there. */
    private const val HELD = "listHeldUntil"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun update(context: Context, address: String) {
        val changed = prefs(context).getString("address", "") != address.trim()
        prefs(context).edit().putString("address", address.trim()).apply { if (changed) for (key in listOf(ANSWERED, FAILURES, TOLD, LIST, WISH, HELD)) remove(key) }.apply()
        if (changed) AlarmSystem.notify(context).cancel(CONTACT_TAG, 0)
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (address.isBlank()) {
            scheduler.cancel(JOB_ID)
            context.getSystemService(AlarmManager::class.java).cancel(turn(context))
            for (kind in domoKinds) AlarmQueue.endDomo(context, kind)
            removeClosed(context, emptyList())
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

    fun arm(context: Context, wait: Long = PERIOD) = armAt(context, System.currentTimeMillis() + wait)

    private fun armAt(context: Context, at: Long) {
        // The address opens only after the first unlock.
        if (!AlarmSystem.unlocked(context) || prefs(context).getString("address", "").isNullOrBlank()) return
        val manager = context.getSystemService(AlarmManager::class.java)
        prefs(context).edit().putLong(NEXT, at).apply()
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

    /** When to ask before the next of the panel's alarms in snooze returns, or 0 with none: read from the queue, as each has its own time. */
    private fun beforeReturn(context: Context, now: Long) =
        AlarmQueue.domoSnoozes(context).map { it.getLong("at") - AHEAD }.filter { it > now }.minOrNull() ?: 0L

    /** After a snooze of the panel's alarm, or its move: what was solved meanwhile, here or on another screen, does not ring again. */
    fun askBeforeReturn(context: Context) {
        if (!AlarmSystem.unlocked(context)) return
        val now = System.currentTimeMillis()
        val at = beforeReturn(context, now)
        // One already due sooner takes it from there.
        if (at > 0L && prefs(context).getLong(NEXT, 0L) !in now..at) armAt(context, at)
    }

    /** The longest snooze for this alarm, in minutes: the list of prices, until its own limit, and never so long that it says nothing. */
    fun longestSnooze(context: Context, job: JSONObject): Int = when {
        domoCase(job) -> LONGEST_CASE
        domoList(job) && AlarmSystem.unlocked(context) -> list(context)?.let { ((it.limit - System.currentTimeMillis()) / 60_000L).toInt().coerceAtLeast(MIN_LONG_SNOOZE) }
        else -> null
    } ?: MAX_LONG_SNOOZE

    /**
     * When to ask again: after [wait], or sooner if a snooze returns ([beforeReturn]) or if the panel said so ([askAt]). For the
     * panel, at most once in [SOON], counted from the last it asked for ([hinted]): a time that just passed, as with another
     * clock, is tried again for a while, and one that makes no sense is left out.
     */
    fun nextAsk(now: Long, wait: Long, askAt: Long?, hinted: Long, beforeReturn: Long): Pair<Long, Boolean> {
        val asked = askAt?.takeIf { it in now - PERIOD..now + PERIOD }
            ?.let { maxOf(it, if (hinted <= now) hinted + SOON else 0L) }?.let { if (it > now) it else now + SOON }
        val own = minOf(now + wait, if (beforeReturn > now) beforeReturn else Long.MAX_VALUE)
        return if (asked != null && asked < own) asked to true else own to false
    }

    /** Whether to tell the host that the phone lost the panel: not for one failure, nor while a phone that just started finds the network. */
    fun outOfTouch(answered: Long, failures: Int, sinceStart: Long, now: Long) =
        failures >= 2 && now - answered >= OUT_OF_TOUCH && sinceStart >= OUT_OF_TOUCH

    private fun list(context: Context) = prefs(context).getString(LIST, null)?.let { runCatching { PriceList.of(JSONObject(it)) }.getOrNull() }

    /** Whether the alarm of the list can wait until [to]: not before the time of the list, nor for so long that the prices would lose theirs. */
    fun canPutOff(context: Context, to: Long): Boolean =
        AlarmSystem.unlocked(context) && list(context)?.let { to > System.currentTimeMillis() && to in it.own..it.limit } == true

    /** He put the list off to [until] on this phone: the panel is told, now or as soon as it answers. */
    fun putOff(context: Context, until: Long) {
        if (!AlarmSystem.unlocked(context)) return
        prefs(context).edit().putLong(WISH, until).apply()
        checkNow(context)
    }

    /** The longer snooze picked for alarms that rang, if the list is one of them. */
    fun putOff(context: Context, finished: List<AlarmFinish>) {
        finished.mapNotNull { it.snoozed }.firstOrNull(::domoList)?.let { putOff(context, it.getLong("at")) }
    }

    /** Refused, the panel's own word is back; without an answer, it is told again on the next turn. */
    private fun deliver(prefs: SharedPreferences, address: String) {
        val wish = prefs.getLong(WISH, 0L)
        if (wish == 0L) return
        // Once it passed, nothing is put off anymore.
        val until = wish.takeIf { it > System.currentTimeMillis() }
        val taken = tellPrivately("$address/api/prices/later", JSONObject().put("until", until ?: JSONObject.NULL).toString(), ANSWER_LIMIT, "x-painel" to "1") ?: return
        // Changed again meanwhile, the new one goes next.
        if (prefs.getLong(WISH, 0L) != wish) return
        val list = prefs.getString(LIST, null)?.let { PriceList.of(JSONObject(it)) }
        prefs.edit().remove(WISH).apply {
            if (taken) putLong(HELD, until ?: 0L)
            if (taken && list != null) putString(LIST, list.copy(until = until?.takeIf { it > list.own }).encode())
        }.apply()
    }

    /** The panel's alarms still to ring, for the list of the app: the ones in snooze and the list of prices before it comes out. */
    fun ahead(context: Context): List<Map<String, Any>> {
        if (!AlarmSystem.unlocked(context)) return emptyList()
        val list = list(context)
        fun card(source: String, title: String, at: Long, original: Long, waiting: Boolean, own: PriceList?) = buildMap<String, Any> {
            put("source", source); put("title", title); put("at", at.toDouble()); put("original", original.toDouble()); put("waiting", waiting)
            own?.let { put("text", it.text); put("limit", it.limit.toDouble()) }
        }
        val waiting = AlarmQueue.domoSnoozes(context).map { job ->
            val own = list.takeIf { domoList(job) }
            card(job.getString("source"), job.optString("title"), job.getLong("at"), own?.own ?: originalTime(job), waiting = true, own) +
                // To the minute, as the app chooses.
                if (domoCase(job)) mapOf("limit" to ((System.currentTimeMillis() / 60_000L + LONGEST_CASE) * 60_000L).toDouble()) else emptyMap()
        }
        if (list == null || AlarmQueue.domo(context, DOMO_LIST) != null) return waiting
        val at = maxOf(list.own, prefs(context).getLong(WISH, 0L).takeIf { it > 0L } ?: list.until ?: 0L)
        return if (at <= System.currentTimeMillis()) waiting else waiting + card(domoSource(DOMO_LIST), list.title, at, list.own, waiting = false, list)
    }

    /**
     * What the alarm of the list does now: until when it waits, and, if it does not, whether it rings again. [wish]: put off on this
     * phone, and the panel does not know yet. [told]: until when the panel says it waits. [held]: until when it was known to.
     */
    fun listTurn(wish: Long, told: Long?, held: Long, now: Long): Pair<Long?, Boolean> {
        val until = (if (wish > 0L) wish else told)?.takeIf { it > now }
        return until to (wish == 0L && until == null && held > now)
    }

    /** Asks right now, as when a case was just solved on the panel's own page. */
    fun checkNow(context: Context) {
        thread(name = "air-domo-check") {
            runCatching { check(context) }.onFailure { Log.w(LOG_TAG, "Consulta ao painel falhou.", it) }
        }
    }

    /** The open items not told yet. */
    fun fresh(items: List<AttentionItem>, seen: Set<String>) = items.filter { it.id !in seen }

    /** Null when the answer is not the panel's list: only the panel itself says that nothing waits anymore. */
    fun parse(body: String): PanelAnswer? {
        val answer = JSONObject(body)
        val items = answer.optJSONArray("items") ?: return null
        return PanelAnswer((0 until items.length()).mapNotNull { index ->
            val item = items.optJSONObject(index) ?: return@mapNotNull null
            AttentionItem(item.optString("id"), item.optString("name"), item.optString("reason"), item.optString("text"), item.optString("title"),
                item.optString("sound").takeIf { it in domoKinds } ?: AttentionItem.NOTICE, item.optLong("until").takeIf { it > 0L }).takeIf { it.id.isNotEmpty() }
        }, answer.optLong("askAt").takeIf { it > 0L }, answer.optJSONObject("list")?.let(PriceList::of), answer.optBoolean("talking"))
    }

    /** What the panel at [address] says, or null without its answer within [limit]. `lista`: this phone has an alarm just for the list of prices. */
    fun ask(address: String, limit: Long = ANSWER_LIMIT): PanelAnswer? = askPrivately("$address/api/attention?lista=1", limit)?.let { runCatching { parse(it) }.getOrNull() }

    /** A question on the line ([AirDomoLine]), answered only when there is news, or null without the panel. */
    fun onLine(context: Context, heard: String): LineAnswer? =
        prefs(context).getString("address", "").orEmpty().trimEnd('/').takeIf { it.isNotEmpty() }?.let { AirDomoLine.ask(it, heard) }

    /** One question at a time, each with its answer followed, and whether there was one. Waiting for the one before has a limit too: a broadcast has little time. */
    fun check(context: Context): Boolean {
        if (!asking.tryLock(ANSWER_LIMIT, TimeUnit.MILLISECONDS)) return false
        return try { follow(context) } finally { asking.unlock() }
    }

    private fun follow(context: Context): Boolean {
        if (!AlarmSystem.unlocked(context)) return false
        val prefs = prefs(context)
        val address = prefs.getString("address", "").orEmpty().trimEnd('/')
        if (address.isEmpty()) return false
        val answer = ask(address)
        // Changed while the panel was asked, what it says no longer counts: with no address left, nothing would take it back.
        if (prefs.getString("address", "").orEmpty().trimEnd('/') != address) return false
        val returned = unreachable(context)
        val now = System.currentTimeMillis()
        // Never answered before, or on a clock since then put back, the wait counts from this try.
        if (answer != null || prefs.getLong(ANSWERED, Long.MAX_VALUE) > now) prefs.edit().putLong(ANSWERED, now).apply()
        val failures = if (answer != null) 0 else prefs.getInt(FAILURES, 0) + 1
        val lost = outOfTouch(prefs.getLong(ANSWERED, now), failures, SystemClock.elapsedRealtime(), now)
        prefs.edit().putInt(FAILURES, failures).apply()
        // Until it is sure, a failure is asked again soon.
        val (at, hinted) = nextAsk(now, if (answer != null || lost) PERIOD else SOON, answer?.askAt, prefs.getLong(HINTED, 0L), beforeReturn(context, now))
        if (hinted) prefs.edit().putLong(HINTED, at).apply()
        armAt(context, at)
        tellContact(context, prefs, lost)
        val items = answer?.items ?: return false
        // First, while the exact alarm that brought it here still lets a service start.
        if (answer.talking) AirDomoLine.open(context)
        removeClosed(context, items)
        // The app shows the list before it rings.
        prefs.edit().putString(LIST, answer.list?.encode()).apply()
        val seen = prefs.getStringSet("seen", emptySet()).orEmpty()
        val fresh = fresh(items, seen)
        for (kind in domoKinds - DOMO_LIST) AlarmQueue.followCases(context, kind, items.filter { it.sound == kind }, seen, returned)
        val prices = items.filter { it.sound == DOMO_LIST }
        val (until, back) = if (prices.isEmpty()) null to false else listTurn(prefs.getLong(WISH, 0L), prices.first().until, prefs.getLong(HELD, 0L), now)
        prefs.edit().putLong(HELD, until ?: 0L).apply()
        if (prices.isEmpty()) AlarmQueue.endDomo(context, DOMO_LIST)
        else AlarmQueue.callDomo(context, DOMO_LIST, domoTitle(prices), returned || back || fresh.any { it.sound == DOMO_LIST }, until)
        fresh.filter { it.sound == AttentionItem.NOTICE }.forEach { notify(context, it) }
        // Only the open ones are kept: an item closed on the panel no longer counts.
        prefs.edit().putStringSet("seen", items.map { it.id }.toSet()).apply()
        // Last, so it never delays a guest.
        deliver(prefs, address)
        return true
    }

    /** The notifications ([tags]) of the cases no longer among the open [items]. */
    fun closed(tags: List<String>, items: List<AttentionItem>): List<String> {
        val open = items.map { NOTICE_TAG + it.id }.toHashSet()
        return tags.filter { it.startsWith(NOTICE_TAG) && it !in open }
    }

    private fun removeClosed(context: Context, items: List<AttentionItem>) = runCatching {
        val manager = AlarmSystem.notify(context)
        for (tag in closed(manager.activeNotifications.mapNotNull { it.tag }, items)) manager.cancel(tag, 0)
    }.onFailure { Log.w(LOG_TAG, "Não foi possível tirar os avisos do Air Domo já resolvidos.", it) }

    /** Tells once, in silence, that the panel does not answer, again only after a restart of the phone, and takes it back when it does. */
    private fun tellContact(context: Context, prefs: SharedPreferences, lost: Boolean) {
        val manager = AlarmSystem.notify(context)
        if (!lost) {
            if (prefs.getInt(FAILURES, 0) == 0) manager.cancel(CONTACT_TAG, 0)
            return
        }
        val answered = prefs.getLong(ANSWERED, 0L)
        val moment = "$answered:${AlarmSystem.starts(context)}"
        if (prefs.getString(TOLD, null) == moment) return
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CONTACT_CHANNEL) == null)
            manager.createNotificationChannel(NotificationChannel(CONTACT_CHANNEL, "Contato com o Air Domo", NotificationManager.IMPORTANCE_LOW))
        val since = sinceText(answered, Date(), DateFormat.getTimeFormat(context), DateFormat.getMediumDateFormat(context))
        val text = "Sem resposta $since. Os casos novos só chegam quando ele voltar."
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CONTACT_CHANNEL) else Notification.Builder(context)
        val notice = builder.setSmallIcon(R.drawable.life_notification)
            .setContentTitle("Sem contato com o Air Domo").setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(OpenedAlarm.launch(context, OpenedAlarm.AIR_DOMO, CONTACT_TAG))
            .setAutoCancel(true).build()
        runCatching { manager.notify(CONTACT_TAG, 0, notice) }.onSuccess { prefs.edit().putString(TOLD, moment).apply() }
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
            .setContentIntent(OpenedAlarm.launch(context, OpenedAlarm.AIR_DOMO, NOTICE_TAG + item.id))
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify(NOTICE_TAG + item.id, 0, notice) }
    }
}

class AirDomoWatchService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread(name = "air-domo-watch") {
            // Armed first: the check brings the next one forward when it has to.
            AirDomoWatch.arm(applicationContext)
            val server = thread(name = "life-server-watch") {
                runCatching { LifeServerWatch.check(applicationContext) }.onFailure { Log.w(LOG_TAG, "Consulta ao servidor do Life falhou.", it) }
            }
            runCatching { AirDomoWatch.check(applicationContext) }.onFailure { Log.w(LOG_TAG, "Consulta ao painel falhou.", it) }
            server.join()
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}
