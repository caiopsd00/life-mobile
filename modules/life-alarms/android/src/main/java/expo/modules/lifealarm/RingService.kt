package expo.modules.lifealarm

import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.text.format.DateFormat
import android.util.Log

private const val PREPARING_NOTIFICATION_ID = 820
private const val FIRST_RING_NOTIFICATION_ID = 821

/** Rings the alarms of the queue, one at a time: the sound, the notification and when each turn ends. */
class RingService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var current: RingingAlarm? = null
    private val sound = RingSound(this)
    private var wakeLock: PowerManager.WakeLock? = null
    private var screenFallback: Runnable? = null
    private var timeout: Runnable? = null
    private var latestStartId = 0
    private var notificationId = FIRST_RING_NOTIFICATION_ID
    // After the user snoozes or dismisses one alarm, the rest of the queue only vibrates until it empties.
    private var quietQueue = false
    private var ringNotificationId = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AlarmDiagnostics.recordCrashes(this)
        AlarmSystem.ensureChannels(this)
    }

    private fun queued() = runCatching { AlarmQueue.queued(this) }.getOrDefault(1).coerceAtLeast(1)

    private fun notification(alarm: RingingAlarm): Notification {
        RingScreen.counted = queued()
        return ringNotification(this, alarm, RingScreen.counted)
    }

    private fun promote(id: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= 34 && getSystemService(AlarmManager::class.java).canScheduleExactAlarms()) {
            try {
                startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
                return
            } catch (error: RuntimeException) {
                Log.w(LOG_TAG, "Tipo de serviço de alarme indisponível.", error)
            }
        }
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(id, notification)
        }
    }

    private fun prepareForeground() {
        if (Build.VERSION.SDK_INT < 26) return
        val channel = "life_alarm_preparing"
        val manager = AlarmSystem.notify(this)
        if (manager.getNotificationChannel(channel) == null) {
            manager.createNotificationChannel(NotificationChannel(channel, "Preparação do despertador", NotificationManager.IMPORTANCE_LOW))
        }
        val builder = Notification.Builder(this, channel).setSmallIcon(R.drawable.life_notification)
            .setContentTitle("Despertador · Life").setOnlyAlertOnce(true)
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_DEFERRED)
        promote(PREPARING_NOTIFICATION_ID, builder.build())
    }

    private fun startNext(closing: Pair<String, String>? = null) {
        var next = AlarmQueue.next(this)
        // Without the panel there is nowhere to solve its case: it waits another turn in silence.
        fun passes(alarm: RingingAlarm) = alarm.job.getLong(RING_UNTIL) <= System.currentTimeMillis() || domoAlarm(alarm.job) && AirDomoWatch.unreachable(this)
        while (next != null && passes(next)) {
            AlarmQueue.finish(this, next.job, snooze = true, byUser = false)?.let { record(next) }
            next = AlarmQueue.next(this)
        }
        if (next == null) {
            quietQueue = false
            RingScreen.summary = RingScreen.mustConfirm
            if (!RingScreen.summary) RingScreen.confirmed()
            RingScreen.closing = closing
            RingScreen.alarm = null
            return leave()
        }
        val alarm = next
        current = alarm
        AlarmDiagnostics.beginTurn(this, alarm.commandKey)
        RingScreen.closing = null
        RingScreen.summary = false
        // A list the user never confirmed must not mix with the alarms of another day.
        RingScreen.outcomes.removeAll { it.at < System.currentTimeMillis() - DISMISSAL_KEEP }
        if (RingScreen.outcomes.isEmpty()) RingScreen.mustConfirm = false
        RingScreen.alarm = alarm
        // Solved a moment ago on another screen, it stops at once.
        if (domoAlarm(alarm.job)) AirDomoWatch.checkNow(this)
        val remaining = (alarm.job.getLong(RING_UNTIL) - System.currentTimeMillis()).coerceAtLeast(1)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Life:RingTimeout")
            .apply { acquire(remaining + 5_000L) }
        timeout = Runnable { finishTurn(alarm, snoozed = true) }.also { handler.postDelayed(it, remaining) }
        AlarmDiagnostics.mark(this, "ringingAt")

        // Foreground promotion already happened before opening the queue. A
        // presentation or persistence error must not kill a ringing turn.
        val id = notificationId++
        // An alarm with its own tone, or one of the panel, always rings with it, even after an action on another alarm.
        val quiet = onlyVibrates(alarm.job, quietQueue)
        if (quiet) AlarmDiagnostics.note(this, "Fila em silêncio após uma ação: só vibração")
        sound.start(alarm, quiet)
        runCatching {
            ringNotificationId = id
            promote(id, notification(alarm))
            val keyguard = getSystemService(KeyguardManager::class.java)
            val power = getSystemService(PowerManager::class.java)
            val lockedAtFire = keyguard.isKeyguardLocked || !power.isInteractive
            val manager = AlarmSystem.notify(this)
            fun fullScreenAllowed() = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
            fun channelIsHigh() = Build.VERSION.SDK_INT < 26 ||
                (manager.getNotificationChannel(AlarmSystem.channel(this, ALARM))?.importance ?: 0) >= NotificationManager.IMPORTANCE_HIGH
            AlarmDiagnostics.screenRequest(this, listOf(
                if (keyguard.isKeyguardLocked) "Aparelho bloqueado" else "Aparelho desbloqueado",
                if (power.isInteractive) "tela ligada" else "tela apagada",
                if (fullScreenAllowed()) "tela cheia permitida" else "tela cheia bloqueada",
                if (channelIsHigh()) "canal de alta prioridade" else "canal abaixo da alta prioridade"
            ).joinToString(" · "))
            if (lockedAtFire && channelIsHigh() && fullScreenAllowed()) {
                // Give System UI first chance. Re-check the actual turn, lock and user grants
                // so a delayed fallback cannot open after a snooze, dismissal or unlock.
                screenFallback = Runnable {
                    if (current?.commandKey != alarm.commandKey || RingScreen.lastShownKey == alarm.commandKey) return@Runnable
                    runCatching {
                        if ((keyguard.isKeyguardLocked || !power.isInteractive) && AlarmSystem.canOpenOverApps(this) &&
                            fullScreenAllowed() && channelIsHigh() && manager.areNotificationsEnabled() &&
                            manager.currentInterruptionFilter in listOf(NotificationManager.INTERRUPTION_FILTER_ALL, NotificationManager.INTERRUPTION_FILTER_ALARMS)) {
                            startActivity(screenIntent(this, OPEN_DIRECTLY, alarm))
                            AlarmDiagnostics.mark(this, "directRequestAt")
                        }
                    }.onFailure { AlarmDiagnostics.failure(this, "Abertura direta da tela", it) }
                }.also { handler.postDelayed(it, 1_500L) }
            }
        }.onFailure { AlarmDiagnostics.failure(this, "Notificação do toque", it) }
        runCatching { AlarmQueue.presented(this, alarm.job) }
            .onFailure { AlarmDiagnostics.failure(this, "Registro do toque na fila", it) }
    }

    /** The notification and the screen of the [alarm] that rings, with the queue as it is now. A failure here never stops the ring. */
    private fun refresh(alarm: RingingAlarm) = runCatching {
        AlarmSystem.notify(this).notify(ringNotificationId, notification(alarm))
        RingScreen.refresh()
    }.onFailure { AlarmDiagnostics.failure(this, "Notificação do toque", it) }

    private fun record(alarm: RingingAlarm, snoozed: Boolean = true) {
        // What the panel asked for is seen in the panel, not in the list of the alarms.
        if (domoAlarm(alarm.job)) return
        RingScreen.outcomes += TurnOutcome(alarm.job.getString("source"), alarm.title, snoozed, System.currentTimeMillis())
    }

    /**
     * Every queued alarm snoozes now. With the volume keys, one with its own tone stays; the gesture on the screen
     * and the notification ([everyTone]) snooze it too. [chosen]: a longer snooze for all of them.
     */
    private fun snoozeQueue(alarm: RingingAlarm, everyTone: Boolean, chosen: Int? = null) {
        if (!everyTone && needsAction(alarm.job)) return
        stopSignals()
        // Without the alarm screen, the notification stays with longer snoozes for the whole queue.
        val fromNotification = !RingScreen.visible
        val finished = try {
            AlarmQueue.snoozeAll(this, alarm.job, everyTone, chosen)
        } catch (error: RuntimeException) {
            Log.e(LOG_TAG, "Não foi possível pôr a fila em soneca. A fila será recuperada.", error)
            return leave()
        }
        current = null
        quietQueue = true
        for (turn in finished) turn.job?.let { record(RingingAlarm(it)) }
        AirDomoWatch.askBeforeReturn(this)
        if (chosen != null) AirDomoWatch.putOff(this, finished)
        // Snoozed from the notification there is no alarm screen to confirm on: the notice of each snooze shows its time.
        if (finished.size > 1 && RingScreen.visible) RingScreen.mustConfirm = true
        startNext(closing(alarm, snoozed = true, finished.firstOrNull()))
        // The panel's alarm returns by itself: its own notice speaks for it.
        val back = finished.filter { turn -> turn.snoozed?.let { !domoAlarm(it) } == true }
        val at = back.minOfOrNull { it.snoozed!!.getLong("at") }
        if (fromNotification && current == null && at != null) runCatching { AlarmQueue.announceQueue(this, at) }
            .onFailure { Log.w(LOG_TAG, "Não foi possível mostrar o aviso da fila em soneca.", it) }
    }

    /** [byUser]: the user snoozed or dismissed it, as opposed to the ring time running out. */
    private fun finishTurn(alarm: RingingAlarm, snoozed: Boolean, byUser: Boolean = false, chosen: Int? = null) {
        // Silence first, so the sound stops the moment the user acts.
        stopSignals()
        val finished = try {
            AlarmQueue.finish(this, alarm.job, snooze = snoozed, chosen = chosen, byUser = byUser)
        } catch (error: RuntimeException) {
            Log.e(LOG_TAG, "Não foi possível concluir o disparo. A fila será recuperada.", error)
            return leave()
        }
        current = null
        if (finished != null) {
            record(alarm, snoozed)
            AirDomoWatch.askBeforeReturn(this)
            if (chosen != null) AirDomoWatch.putOff(this, listOf(finished))
        }
        if (byUser) quietQueue = true
        // Two or more alarms handled one after the other end in the same list, to confirm what happened to each.
        if (byUser && RingScreen.visible && RingScreen.outcomes.distinctBy { it.source }.size > 1) RingScreen.mustConfirm = true
        startNext(if (byUser) closing(alarm, snoozed, finished) else null)
    }

    /** What the screen says once the queue empties after the user's own action. */
    private fun closing(alarm: RingingAlarm, snoozed: Boolean, finished: AlarmFinish?): Pair<String, String>? = runCatching {
        val clock = DateFormat.getTimeFormat(this)
        closingMessage(alarm.title, snoozed, finished) { returnMoment(it, System.currentTimeMillis(), clock) }
    }.getOrNull()

    /** Nothing else rings from here: the service ends, unless Android already asked for another start. */
    private fun leave() {
        current = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelfResult(latestStartId)
    }

    private fun stopSignals() {
        screenFallback?.let(handler::removeCallbacks)
        screenFallback = null
        timeout?.let(handler::removeCallbacks)
        timeout = null
        sound.stop()
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId = startId
        try {
            if (intent?.action == RESUME_RINGING) {
                // Meet Android's foreground deadline before reading or rewriting the alarm queue.
                if (current == null) prepareForeground()
                AlarmDiagnostics.mark(this, "serviceAt")
            }
            when (intent?.action) {
                SNOOZE, DISMISS, SNOOZE_ALL, SNOOZE_QUEUE -> {
                    val key = intent.getStringExtra(EXTRA_ALARM_ID)
                    val alarm = current ?: AlarmQueue.next(this)
                    if (alarm != null && alarm.commandKey == key) {
                        val picked = intent.getIntExtra(EXTRA_MINUTES, 0).takeIf { it > 0 }
                        if (intent.action == SNOOZE_ALL || intent.action == SNOOZE_QUEUE) {
                            snoozeQueue(alarm, everyTone = intent.action == SNOOZE_QUEUE,
                                chosen = picked?.coerceAtMost(MAX_LONG_SNOOZE))
                        }
                        else finishTurn(alarm, snoozed = intent.action == SNOOZE, byUser = true,
                            chosen = picked?.coerceAtMost(AirDomoWatch.longestSnooze(this, alarm.job)))
                    } else if (current == null) startNext()
                }
                SOLVED -> {
                    val alarm = current
                    if (alarm == null) startNext()
                    else if (alarm.commandKey == intent.getStringExtra(EXTRA_ALARM_ID)) {
                        stopSignals()
                        current = null
                        // Turned on in the middle of it, "Não perturbe" only keeps it for later.
                        val kept = AlarmQueue.keeps(this, alarm)
                        // The list of prices put off on the panel only stops for now.
                        val back = if (domoList(alarm.job) && !kept) AlarmQueue.domo(this, DOMO_LIST) else null
                        startNext(if (back != null) closing(alarm, snoozed = true, AlarmFinish(back))
                            else (if (kept) "Em Não perturbe" else if (domoAlarm(alarm.job)) "Resolvido" else "Finalizado") to alarm.title)
                    }
                }
                else -> {
                    val alarm = current
                    if (alarm == null) startNext()
                    else if (intent?.action == REFRESH) refresh(alarm)
                    else if (intent?.action == RESUME_RINGING) {
                        AlarmQueue.collect(this, ALARM)
                        // Another alarm joined the one that rings: its notification counts it and offers to snooze them all.
                        if (queued() != RingScreen.counted) refresh(alarm)
                    }
                }
            }
            return START_STICKY
        } catch (error: RuntimeException) {
            Log.e(LOG_TAG, "Falha no início do toque. A fila tentará recuperar o disparo.", error)
            AlarmDiagnostics.failure(this, "Início do toque", error)
            current = null
            RingScreen.alarm = null
            stopSignals()
            runCatching { AlarmQueue.collect(this, ALARM) }
            leave()
            return START_NOT_STICKY
        } finally {
            RingStartup.release(intent)
        }
    }

    override fun onDestroy() {
        if (current != null) AlarmDiagnostics.note(this, "Serviço do despertador interrompido durante o toque")
        stopSignals()
        RingScreen.alarm = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
