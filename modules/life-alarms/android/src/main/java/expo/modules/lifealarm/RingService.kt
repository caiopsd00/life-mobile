package expo.modules.lifealarm

import android.app.Activity
import android.app.ActivityOptions
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextClock
import android.widget.TextView
import java.util.Date
import java.util.concurrent.Executors
import kotlin.math.min
import kotlin.math.roundToInt

private const val DISMISS = "life.alarm.DISMISS"
private const val SNOOZE = "life.alarm.SNOOZE"
/** The volume keys: snooze the ringing alarm and the queued ones with the standard sound together. */
private const val SNOOZE_ALL = "life.alarm.SNOOZE_ALL"
/**
 * The gesture on the screen, left and then up, or the notification's "Soneca All": every queued alarm snoozes,
 * also those with their own tone.
 */
private const val SNOOZE_QUEUE = "life.alarm.SNOOZE_QUEUE"
private const val OPEN_FULL_SCREEN = "life.alarm.FULL_SCREEN"
private const val OPEN_FROM_NOTIFICATION = "life.alarm.OPEN"
private const val OPEN_DIRECTLY = "life.alarm.DIRECT"
private const val EXTRA_ALARM_ID = "alarm_id"
private const val EXTRA_MINUTES = "minutes"
private const val RING_GROUP = "life.group.ringing"
/** Longer snoozes offered on the alarm screen, and the limits of its − and + stepper. */
private val longSnoozes = listOf(15, 20, 30, 45, 60, 90)
private const val MAX_LONG_SNOOZE = 12 * 60
private const val PREPARING_NOTIFICATION_ID = 820
private const val FIRST_RING_NOTIFICATION_ID = 821
/** How long the alarm sounds over music, at the alarm volume the user chose, before it only vibrates. */
private const val OVER_MUSIC_MILLIS = 10_000L
private val toneLoader = Executors.newFixedThreadPool(2)

// Service commands and activity lifecycle callbacks run on the same main thread.
private object RingScreen {
    var lastShownKey: String? = null
    /** Set just before the queue empties after the user's own action, for the screen's closing message. */
    var closing: Pair<String, String>? = null
    /**
     * What happened to each alarm of the queue. Once several snooze together the list waits for the user's OK, even if
     * other alarms ring first; otherwise it goes away with the queue.
     */
    val outcomes = mutableListOf<TurnOutcome>()
    var mustConfirm = false
    /** Whether the alarm screen is open on the display. */
    var visible = false
    var summary: QueueSummary? = null
    fun confirmed() {
        outcomes.clear()
        mustConfirm = false
        summary = null
    }
    val listeners = mutableSetOf<(RingingAlarm?) -> Unit>()
    var alarm: RingingAlarm? = null
        set(value) {
            field = value
            listeners.toList().forEach { it(value) }
        }
}

private fun ringAction(context: Context, action: String, alarm: RingingAlarm): Intent =
    Intent(context, RingService::class.java).setAction(action)
        // PendingIntent identity ignores extras. Include the ID so an old button stays bound to its alarm.
        .setData(Uri.Builder().scheme("life-alarm").authority("ring").appendPath(alarm.commandKey).build())
        .putExtra(EXTRA_ALARM_ID, alarm.commandKey)

private fun screenIntent(context: Context, action: String, alarm: RingingAlarm): Intent =
    Intent(context, RingActivity::class.java).setAction(action)
        .setData(Uri.Builder().scheme("life-alarm").authority("screen").appendPath(alarm.commandKey).build())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NO_USER_ACTION)

class RingService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var current: RingingAlarm? = null
    private var audio: MediaPlayer? = null
    private var preparingAudio: Runnable? = null
    private var audioRequest = 0L
    private var fallbackTone: ToneGenerator? = null
    private var fallbackStarted = false
    private val pulse = object : Runnable {
        override fun run() {
            val tone = fallbackTone ?: return
            if (tone.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 750) && !fallbackStarted) {
                fallbackStarted = true
                AlarmDiagnostics.mark(this@RingService, "audioAt")
            }
            handler.postDelayed(this, 1_200)
        }
    }
    // Gradual volume scales the player only. The alarm volume the user chose in Android stays untouched
    // and is the ceiling the ramp reaches.
    private var rampStartedAt = 0L
    private var rampMillis = 0L
    private val ramp = object : Runnable {
        override fun run() {
            val media = audio ?: return
            val level = rampLevel()
            runCatching { media.setVolume(level, level) }
            if (level < 1f) handler.postDelayed(this, 80)
        }
    }
    private fun rampLevel(): Float {
        if (rampMillis <= 0) return 1f
        val progress = ((SystemClock.elapsedRealtime() - rampStartedAt).toFloat() / rampMillis).coerceIn(0f, 1f)
        // Loudness is perceived roughly logarithmically; a squared curve rises evenly to the ear.
        return progress * progress
    }
    // Over music the alarm sounds at 100% of the chosen alarm volume for a short while, then keeps only its vibration.
    private var musicSilence: Runnable? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var screenFallback: Runnable? = null
    private var timeout: Runnable? = null
    private var latestStartId = 0
    private var notificationId = FIRST_RING_NOTIFICATION_ID
    // After the user snoozes or dismisses one alarm, the rest of the queue only vibrates until it empties.
    private var quietQueue = false
    private var ringNotificationId = 0
    /** Whether the notification on screen offers to snooze the whole queue. */
    private var offersQueue = false

    @Suppress("DEPRECATION")
    private fun vibrator(): Vibrator? = if (Build.VERSION.SDK_INT >= 31) getSystemService(VibratorManager::class.java).defaultVibrator else getSystemService(Vibrator::class.java)
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AlarmDiagnostics.recordCrashes(this)
        AlarmQueue.ensureChannels(this)
    }

    private fun queueWaits() = runCatching { AlarmQueue.queued(this) }.getOrDefault(1) > 1

    private fun ringNotification(alarm: RingingAlarm): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE
        fun displayIntent(action: String) = screenIntent(this, action, alarm)
        // Only the immutable intent for the native alarm screen may launch from
        // the background. System UI still applies the full-screen permission.
        val launchOptions = if (Build.VERSION.SDK_INT >= 35) ActivityOptions.makeBasic().apply {
            @Suppress("DEPRECATION")
            setPendingIntentCreatorBackgroundActivityStartMode(
                if (Build.VERSION.SDK_INT >= 36) ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
                else ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            )
        }.toBundle() else null
        val automatic = PendingIntent.getActivity(this, 0, displayIntent(OPEN_FULL_SCREEN), flags, launchOptions)
        val tapped = PendingIntent.getActivity(this, 0, displayIntent(OPEN_FROM_NOTIFICATION), flags)
        fun service(action: String) = PendingIntent.getService(this, 0, ringAction(this, action, alarm), flags)
        val standard = alarm.job.optInt("snooze", 10).coerceIn(1, 24 * 60 - 1)
        // Longer snoozes are on the notification of the alarm once snoozed. With a single alarm, "all" would repeat "Soneca".
        offersQueue = queueWaits()
        val actions = listOfNotNull("Soneca" to service(SNOOZE), if (offersQueue) "Soneca All" to service(SNOOZE_QUEUE) else null,
            "Desativar" to service(DISMISS))
        // Three buttons leave no room for the length, so the text carries it.
        val length = "soneca de ${snoozeLength(standard).replace(" minutos", " min")}"
        val text = if (alarm.title.isBlank()) length.replaceFirstChar { it.uppercase() } else "${alarm.title} · $length"
        @Suppress("DEPRECATION")
        fun base(): Notification.Builder {
            val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, AlarmQueue.channel(this, ALARM))
                else Notification.Builder(this).setPriority(Notification.PRIORITY_MAX)
            if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            // With the alarm screen open, a banner would only cover it: the notification waits in the shade.
            if (RingScreen.visible && Build.VERSION.SDK_INT >= 26) {
                builder.setGroup(RING_GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
            }
            return builder.setSmallIcon(R.drawable.life_notification).setContentTitle("Despertador · Life")
                .setFullScreenIntent(automatic, true).setCategory(Notification.CATEGORY_ALARM).setOngoing(true).setContentIntent(tapped)
                .apply { for ((label, intent) in actions) addAction(Notification.Action.Builder(null, label, intent).build()) }
        }
        // When personal content is hidden, keep the two controls on the
        // lock screen without including the event or alarm name.
        val publicVersion = base().setVisibility(Notification.VISIBILITY_PUBLIC).build()
        // Android applies the user's grant and can retain actionable heads-up
        // presentation when the full-screen launch is denied.
        return base().setPublicVersion(publicVersion)
            .setLargeIcon(Icon.createWithResource(this, applicationInfo.icon))
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setVisibility(Notification.VISIBILITY_PRIVATE).build()
    }

    private fun startAudio(alarm: RingingAlarm) {
        val preferred = alarm.job.optString("toneUri").takeIf { alarm.job.optString("sound") == "custom" && it.isNotBlank() }
            ?.let(Uri::parse)
        val defaultTone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        playTone(preferred ?: defaultTone, defaultTone.takeIf { preferred != null && preferred != it })
    }

    private fun playTone(uri: Uri?, backup: Uri?) {
        if (uri == null) {
            startFallbackTone()
            return
        }
        val request = ++audioRequest
        fun recover(error: Throwable) {
            if (audioRequest != request) return
            audioRequest++
            preparingAudio?.let(handler::removeCallbacks)
            preparingAudio = null
            audio?.release()
            audio = null
            AlarmDiagnostics.failure(this, "Arquivo de toque · usando reserva", error)
            if (backup != null) playTone(backup, null) else startFallbackTone()
        }
        // A content provider can block in setDataSource itself. Keep the main
        // thread and its fallback timer independent of that lookup.
        preparingAudio = Runnable { recover(IllegalStateException("Tempo de abertura do toque excedido")) }
            .also { handler.postDelayed(it, 2_500L) }
        toneLoader.execute {
            val player = runCatching {
                val media = MediaPlayer()
                try {
                    media.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    media.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK)
                    media.setDataSource(this, uri)
                    media.isLooping = true
                    media.prepare()
                    media
                } catch (error: Exception) {
                    media.release()
                    throw error
                }
            }
            handler.post {
                player.fold(onSuccess = { media ->
                    if (audioRequest != request) {
                        media.release()
                    } else {
                        preparingAudio?.let(handler::removeCallbacks)
                        preparingAudio = null
                        audio = media
                        media.setOnErrorListener { _, what, extra ->
                            recover(IllegalStateException("MediaPlayer $what/$extra"))
                            true
                        }
                        try {
                            val level = rampLevel()
                            media.setVolume(level, level)
                            media.start()
                            if (level < 1f) {
                                handler.removeCallbacks(ramp)
                                handler.postDelayed(ramp, 80)
                            }
                            AlarmDiagnostics.mark(this, "audioAt")
                        } catch (error: RuntimeException) { recover(error) }
                    }
                }, onFailure = ::recover)
            }
        }
    }

    private fun startFallbackTone() {
        // Use the alarm-volume stream if a custom or system audio file cannot be opened.
        fallbackTone = runCatching { ToneGenerator(AudioManager.STREAM_ALARM, 80) }
            .onFailure { AlarmDiagnostics.failure(this, "Som de reserva", it) }.getOrNull()
        if (fallbackTone != null) handler.post(pulse)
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
        val manager = AlarmQueue.notify(this)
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
        while (next != null && next.job.getLong(RING_UNTIL) <= System.currentTimeMillis()) {
            AlarmQueue.finish(this, next.job, snooze = true)?.let { record(next) }
            next = AlarmQueue.next(this)
        }
        if (next == null) {
            quietQueue = false
            if (RingScreen.mustConfirm) {
                val clock = android.text.format.DateFormat.getTimeFormat(this)
                RingScreen.summary = runCatching { queueSummary(RingScreen.outcomes, AlarmQueue.returns(this)) { clock.format(Date(it)) } }.getOrNull()
            }
            if (RingScreen.summary == null) RingScreen.confirmed()
            RingScreen.closing = closing
            RingScreen.alarm = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        val alarm = next
        current = alarm
        AlarmDiagnostics.beginTurn(this, alarm.commandKey)
        RingScreen.closing = null
        RingScreen.summary = null
        // A list the user never confirmed must not mix with the alarms of another day.
        RingScreen.outcomes.removeAll { it.at < System.currentTimeMillis() - DISMISSAL_KEEP }
        if (RingScreen.outcomes.isEmpty()) RingScreen.mustConfirm = false
        RingScreen.alarm = alarm
        val remaining = (alarm.job.getLong(RING_UNTIL) - System.currentTimeMillis()).coerceAtLeast(1)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Life:RingTimeout")
            .apply { acquire(remaining + 5_000L) }
        timeout = Runnable { finishTurn(alarm, snoozed = true) }.also { handler.postDelayed(it, remaining) }
        AlarmDiagnostics.mark(this, "ringingAt")

        // Foreground promotion already happened before opening the queue. A
        // presentation or persistence error must not kill a ringing turn.
        val id = notificationId++
        rampStartedAt = SystemClock.elapsedRealtime()
        rampMillis = alarm.job.optInt("rampSeconds", 0).coerceIn(0, 600) * 1000L
        // An alarm with its own tone always rings with it, even after an action on another alarm.
        val quiet = quietQueue && !customTone(alarm.job)
        if (quiet) AlarmDiagnostics.note(this, "Fila em silêncio após uma ação: só vibração")
        if (!quiet && alarm.job.optString("sound") != "silent") {
            if (runCatching { getSystemService(AudioManager::class.java).isMusicActive }.getOrDefault(false)) soundOverMusic(alarm)
            runCatching { startAudio(alarm) }.onFailure {
                AlarmDiagnostics.failure(this, "Início do áudio", it)
                startFallbackTone()
            }
        }
        if (quiet || alarm.job.optBoolean("vibrate")) {
            runCatching { vibrateAlarm() }.onSuccess { AlarmDiagnostics.mark(this, "vibrationAt") }
                .onFailure { AlarmDiagnostics.failure(this, "Vibração", it) }
        }
        runCatching {
            ringNotificationId = id
            promote(id, ringNotification(alarm))
            val keyguard = getSystemService(KeyguardManager::class.java)
            val power = getSystemService(PowerManager::class.java)
            val lockedAtFire = keyguard.isKeyguardLocked || !power.isInteractive
            val manager = AlarmQueue.notify(this)
            fun fullScreenAllowed() = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
            fun channelIsHigh() = Build.VERSION.SDK_INT < 26 ||
                (manager.getNotificationChannel(AlarmQueue.channel(this, ALARM))?.importance ?: 0) >= NotificationManager.IMPORTANCE_HIGH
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
                        if ((keyguard.isKeyguardLocked || !power.isInteractive) && AlarmQueue.canOpenOverApps(this) &&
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

    /**
     * Music is playing (Spotify, WhatsApp audio or any other app): nothing is paused. The alarm skips the
     * gradual rise and starts at 100% of the alarm volume the user set in Android, which stays untouched.
     * After [OVER_MUSIC_MILLIS] it goes quiet and keeps vibrating as configured.
     */
    private fun soundOverMusic(alarm: RingingAlarm) {
        rampMillis = 0
        AlarmDiagnostics.mark(this, "overMusicAt")
        musicSilence = Runnable {
            musicSilence = null
            if (current?.commandKey != alarm.commandKey) return@Runnable
            silenceAudio()
            AlarmDiagnostics.mark(this, "overMusicSilencedAt")
        }.also { handler.postDelayed(it, OVER_MUSIC_MILLIS) }
    }

    private fun silenceAudio() {
        musicSilence?.let(handler::removeCallbacks)
        musicSilence = null
        audioRequest++
        preparingAudio?.let(handler::removeCallbacks)
        preparingAudio = null
        fallbackStarted = false
        handler.removeCallbacks(ramp)
        audio?.release()
        audio = null
        handler.removeCallbacks(pulse)
        fallbackTone?.release()
        fallbackTone = null
    }

    @Suppress("DEPRECATION")
    private fun vibrateAlarm() {
        val vibration = vibrator() ?: return
        val pattern = longArrayOf(0, 550, 550)
        when {
            Build.VERSION.SDK_INT >= 33 -> vibration.vibrate(VibrationEffect.createWaveform(pattern, 0),
                VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
            Build.VERSION.SDK_INT >= 26 -> vibration.vibrate(VibrationEffect.createWaveform(pattern, 0),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
            else -> vibration.vibrate(pattern, 0)
        }
    }

    private fun record(alarm: RingingAlarm, snoozed: Boolean = true) {
        RingScreen.outcomes += TurnOutcome(alarm.job.getString("source"), alarm.title, snoozed, System.currentTimeMillis())
    }

    /**
     * Every queued alarm snoozes now. With the volume keys, one with its own tone stays; the gesture on the screen
     * ([everyTone]) snoozes it too.
     */
    private fun snoozeQueue(alarm: RingingAlarm, everyTone: Boolean) {
        if (!everyTone && customTone(alarm.job)) return
        stopSignals()
        val finished = try {
            AlarmQueue.snoozeAll(this, alarm.job, everyTone)
        } catch (error: RuntimeException) {
            Log.e(LOG_TAG, "Não foi possível pôr a fila em soneca. A fila será recuperada.", error)
            current = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        current = null
        quietQueue = true
        for (turn in finished) turn.job?.let { record(RingingAlarm(it)) }
        // Snoozed from the notification there is no alarm screen to confirm on: the notice of each snooze shows its time.
        if (finished.size > 1 && RingScreen.visible) RingScreen.mustConfirm = true
        val closing = runCatching {
            val clock = android.text.format.DateFormat.getTimeFormat(this)
            closingMessage(alarm.title, true, finished.firstOrNull()) { clock.format(Date(it)) }
        }.getOrNull()
        startNext(closing)
    }

    /** [byUser]: the user snoozed or dismissed it, as opposed to the ring time running out. */
    private fun finishTurn(alarm: RingingAlarm, snoozed: Boolean, byUser: Boolean = false, chosen: Int? = null) {
        // Silence first, so the sound stops the moment the user acts.
        stopSignals()
        val finished = try {
            AlarmQueue.finish(this, alarm.job, snooze = snoozed, chosen = chosen)
        } catch (error: RuntimeException) {
            Log.e(LOG_TAG, "Não foi possível concluir o disparo. A fila será recuperada.", error)
            stopSignals()
            current = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        current = null
        if (finished != null) record(alarm, snoozed)
        if (byUser) quietQueue = true
        val closing = if (!byUser) null else runCatching {
            val clock = android.text.format.DateFormat.getTimeFormat(this)
            closingMessage(alarm.title, snoozed, finished) { clock.format(Date(it)) }
        }.getOrNull()
        startNext(closing)
    }

    private fun stopSignals() {
        screenFallback?.let(handler::removeCallbacks)
        screenFallback = null
        timeout?.let(handler::removeCallbacks)
        timeout = null
        silenceAudio()
        runCatching { vibrator()?.cancel() }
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
                        if (intent.action == SNOOZE_ALL || intent.action == SNOOZE_QUEUE) {
                            snoozeQueue(alarm, everyTone = intent.action == SNOOZE_QUEUE)
                        }
                        else finishTurn(alarm, snoozed = intent.action == SNOOZE, byUser = true,
                            chosen = intent.getIntExtra(EXTRA_MINUTES, 0).takeIf { it in 1..MAX_LONG_SNOOZE })
                    } else if (current == null) startNext()
                }
                else -> if (current == null) startNext()
                    else if (intent?.action == RESUME_RINGING) {
                        AlarmQueue.collect(this, ALARM)
                        // Another alarm joined the one that rings: its notification now offers to snooze them all.
                        val alarm = current
                        if (alarm != null && !offersQueue && queueWaits()) {
                            AlarmQueue.notify(this).notify(ringNotificationId, ringNotification(alarm))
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
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(startId)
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

class RingActivity : Activity() {
    private lateinit var title: TextView
    private lateinit var slider: AlarmSlider
    private lateinit var content: View
    private lateinit var longPanel: View
    private lateinit var longValue: TextView
    private lateinit var longConfirm: TextView
    private var longMinutes = 25
    private lateinit var closingPanel: LinearLayout
    private lateinit var closingHeadline: TextView
    private lateinit var closingDetail: TextView
    private lateinit var closingList: LinearLayout
    private lateinit var closingScroll: View
    private lateinit var closingConfirm: View
    private val closer = Handler(Looper.getMainLooper())
    private var closingShown = false
    private var displayed: RingingAlarm? = null
    private val render: (RingingAlarm?) -> Unit = { alarm ->
        val changed = displayed?.commandKey != alarm?.commandKey
        val wasShowing = displayed != null
        displayed = alarm
        if (alarm == null) {
            val message = RingScreen.closing
            RingScreen.closing = null
            val summary = RingScreen.summary
            when {
                closingShown -> Unit
                // Waits for the OK even if the screen was opened again meanwhile.
                summary != null -> showSummary(summary)
                message != null && wasShowing -> showClosing(message)
                else -> finish()
            }
        } else {
            if (closingShown) hideClosing()
            if (hasWindowFocus()) recordFocus(alarm)
            title.text = alarm.title
            title.visibility = if (alarm.title.isBlank()) View.GONE else View.VISIBLE
            val snooze = alarm.job.optInt("snooze", 10).coerceIn(1, 24 * 60 - 1)
            val snoozeText = if (snooze % 60 == 0) "${snooze / 60} h" else if (snooze > 60) "${snooze / 60} h ${snooze % 60} min" else "$snooze min"
            // Only for screen readers: on the screen, the labels of the slider are enough.
            slider.contentDescription = "Deslize para a esquerda para soneca de $snoozeText ou para a direita para desativar." +
                if (customTone(alarm.job)) " Os botões de volume não agem neste despertador." else ""
            slider.onSnooze = { startService(ringAction(this, SNOOZE, alarm)) }
            slider.onSnoozeAll = { startService(ringAction(this, SNOOZE_QUEUE, alarm)) }
            slider.queued = { runCatching { AlarmQueue.queued(this) }.getOrDefault(1) }
            slider.onDismiss = { startService(ringAction(this, DISMISS, alarm)) }
            if (changed) {
                slider.reset()
                hideLongSnooze()
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AlarmDiagnostics.recordCrashes(this)
        intent.data?.lastPathSegment?.let { AlarmDiagnostics.markOnce(this, it, "activityCreatedAt") }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        // Some OEM builds still read only the window flags when deciding
        // whether an activity may cover the keyguard. They never unlock it.
        window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val lime = Color.rgb(202, 226, 17)
        val muted = Color.rgb(156, 163, 172)
        val backdrop = Color.rgb(18, 20, 22)
        window.statusBarColor = backdrop
        window.navigationBarColor = backdrop

        // Waking eyes must find the time and the name at once: the screen has no other text besides the actions.
        val logo = ImageView(this).apply {
            setImageResource(applicationInfo.icon)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        // Sized by the screen, not by the font setting, so it stays large and never overflows.
        val clockSize = resources.displayMetrics.run { min(widthPixels, heightPixels) } * 0.26f
        val clock = TextClock(this).apply {
            format24Hour = "HH:mm"
            format12Hour = "h:mm"
            setTextSize(TypedValue.COMPLEX_UNIT_PX, clockSize)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            letterSpacing = -0.02f
            includeFontPadding = false
            gravity = Gravity.CENTER
            maxLines = 1
            setTextColor(Color.WHITE)
        }
        // In 12-hour mode a small AM/PM sits beside the time; in 24-hour mode it stays empty.
        val meridiem = TextClock(this).apply {
            format24Hour = ""
            format12Hour = "a"
            textSize = 26f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            includeFontPadding = false
            setTextColor(muted)
            setPadding(dp(6), 0, 0, 0)
            visibility = if (android.text.format.DateFormat.is24HourFormat(this@RingActivity)) View.GONE else View.VISIBLE
        }
        val time = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            isBaselineAligned = true
            addView(clock, LinearLayout.LayoutParams(-2, -2))
            addView(meridiem, LinearLayout.LayoutParams(-2, -2))
        }
        title = TextView(this).apply {
            textSize = 38f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            gravity = Gravity.CENTER
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.rgb(236, 238, 240))
            setPadding(0, dp(40), 0, 0)
        }
        slider = AlarmSlider(this)

        // Time and name sit a little higher and the slider a little lower, so the screen breathes.
        val main = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(time, LinearLayout.LayoutParams(-1, -2))
            addView(title, LinearLayout.LayoutParams(-1, -2))
        }
        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            // The slider draws its upward track above its own bounds.
            clipChildren = false
            addView(slider, LinearLayout.LayoutParams(-1, -2))
            addView(pill("Soneca mais longa", lime, Color.rgb(28, 32, 20), Color.rgb(74, 81, 54)) { showLongSnooze() }.apply {
                textSize = 20f
                typeface = Typeface.create("sans-serif", Typeface.BOLD)
            }, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(28) })
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
            clipChildren = false
            addView(logo, LinearLayout.LayoutParams(dp(26), dp(26)).apply { gravity = Gravity.CENTER_HORIZONTAL })
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.8f))
            addView(main, LinearLayout.LayoutParams(-1, -2))
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.6f).apply { topMargin = dp(48) })
            addView(controls, LinearLayout.LayoutParams(-1, -2))
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.75f))
        }
        content = root
        closingHeadline = TextView(this).apply {
            textSize = 26f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
        }
        closingDetail = TextView(this).apply {
            textSize = 17f
            gravity = Gravity.CENTER
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(muted)
            setPadding(0, dp(10), 0, 0)
        }
        closingList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        closingScroll = ScrollView(this).apply {
            isFillViewport = true
            visibility = View.GONE
            addView(closingList)
        }
        closingConfirm = pill("OK", backdrop, lime, null) { confirmSummary() }.apply {
            textSize = 22f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            visibility = View.GONE
        }
        // The closing message covers the screen and takes the touches, so the slider cannot act twice.
        closingPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), 0, dp(32), 0)
            visibility = View.GONE
            isClickable = true
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE
            addView(ImageView(this@RingActivity).apply {
                setImageResource(applicationInfo.icon)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(dp(44), dp(44)).apply { bottomMargin = dp(18) })
            addView(closingHeadline, LinearLayout.LayoutParams(-1, -2))
            addView(closingDetail, LinearLayout.LayoutParams(-1, -2))
            // With the list, the alarms take the middle of the screen and the OK stays in reach at the bottom.
            addView(closingScroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = dp(20); bottomMargin = dp(20) })
            addView(closingConfirm, LinearLayout.LayoutParams(-1, -2))
        }
        longPanel = longSnoozePanel(lime, muted)
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            // A soft glow behind the time keeps the dark screen easy on waking eyes.
            background = GradientDrawable().apply {
                gradientType = GradientDrawable.RADIAL_GRADIENT
                colors = intArrayOf(Color.rgb(38, 44, 22), backdrop)
                gradientRadius = resources.displayMetrics.widthPixels * 0.9f
                setGradientCenter(0.5f, 0.42f)
            }
            addView(root)
        }
        setContentView(android.widget.FrameLayout(this).apply {
            background = scroll.background
            scroll.background = null
            addView(scroll, android.widget.FrameLayout.LayoutParams(-1, -1))
            addView(longPanel, android.widget.FrameLayout.LayoutParams(-1, -1))
            addView(closingPanel, android.widget.FrameLayout.LayoutParams(-1, -1))
        })
        // Listen for the whole lifetime, not only while started: a screen left
        // stopped behind the keyguard must still close when its turn ends.
        RingScreen.listeners.add(render)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val alarm = displayed ?: return super.dispatchKeyEvent(event)
        if (event.keyCode != KeyEvent.KEYCODE_VOLUME_UP && event.keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) {
            return super.dispatchKeyEvent(event)
        }
        // An alarm with its own tone ignores the volume keys: only an action on the screen handles it.
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 && !customTone(alarm.job)) {
            startService(ringAction(this, SNOOZE_ALL, alarm))
        }
        // Consume the release and repeats so holding a key cannot snooze the next turn or lower the alarm.
        return true
    }

    override fun onStart() {
        super.onStart()
        RingScreen.visible = true
        attach(intent)
    }

    /** A closing screen no longer shows the next alarm, so its notification must open a new one. */
    override fun finish() {
        RingScreen.visible = false
        super.finish()
    }

    override fun onStop() {
        RingScreen.visible = false
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        attach(intent)
    }

    private fun attach(intent: Intent) {
        val key = intent.data?.lastPathSegment
        val live = RingScreen.alarm
        val alarm = live ?: key?.let { AlarmQueue.activeForScreen(this, it) }
        render(alarm)
        if (alarm == null) return
        if (key == alarm.commandKey) when (intent.action) {
            OPEN_FULL_SCREEN -> AlarmDiagnostics.markOnce(this, key, "automaticScreenAt")
            OPEN_DIRECTLY -> AlarmDiagnostics.markOnce(this, key, "directScreenAt")
        }
        if (live == null) {
            // A system launch can restore this activity before the sticky
            // service. Resume only the unexpired turn found in native storage.
            val resume = Intent(this, RingService::class.java).setAction(RESUME_RINGING)
            try {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(resume) else startService(resume)
            } catch (error: RuntimeException) {
                AlarmDiagnostics.failure(this, "Retomada do serviço na tela do alarme", error)
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) displayed?.let(::recordFocus)
    }

    private fun recordFocus(alarm: RingingAlarm) {
        RingScreen.lastShownKey = alarm.commandKey
        AlarmDiagnostics.markOnce(this, alarm.commandKey, "screenAt")
    }

    override fun onDestroy() {
        closer.removeCallbacksAndMessages(null)
        RingScreen.listeners.remove(render)
        super.onDestroy()
    }

    private fun pill(label: String, textColor: Int, fill: Int, stroke: Int?, action: () -> Unit) = TextView(this).apply {
        text = label
        textSize = 15f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        setTextColor(textColor)
        setPadding(dp(20), dp(13), dp(20), dp(13))
        background = GradientDrawable().apply {
            cornerRadius = dp(22).toFloat()
            setColor(fill)
            stroke?.let { setStroke(dp(1), it) }
        }
        isClickable = true
        isFocusable = true
        setOnClickListener { action() }
    }

    /** Longer snoozes over the alarm screen. A tap on a length snoozes at once; the sound keeps playing until then. */
    private fun longSnoozePanel(lime: Int, muted: Int): View {
        val surface = Color.rgb(31, 34, 38)
        val field = Color.rgb(38, 42, 46)
        val outline = Color.rgb(58, 63, 69)
        val onLime = Color.rgb(18, 20, 22)
        fun label(value: String, size: Float, color: Int) = TextView(this).apply {
            text = value
            textSize = size
            setTextColor(color)
        }
        longValue = label("", 22f, Color.WHITE).apply {
            gravity = Gravity.CENTER
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        longConfirm = pill("", onLime, lime, null) { snoozeFor(longMinutes) }
        fun step(symbol: String, description: String, delta: Int) = pill(symbol, lime, Color.rgb(51, 56, 61), null) {
            setLongMinutes((longMinutes + delta).coerceIn(5, MAX_LONG_SNOOZE))
        }.apply { textSize = 22f; contentDescription = description }
        val sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(20), dp(22), dp(28))
            isClickable = true
            background = GradientDrawable().apply {
                setColor(surface)
                val radius = dp(28).toFloat()
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            }
            addView(label("Soneca mais longa", 20f, Color.WHITE).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) })
            addView(label("Toque num tempo para entrar em soneca agora", 14f, muted))
            for (row in longSnoozes.chunked(3)) addView(LinearLayout(this@RingActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                for ((index, minutes) in row.withIndex()) addView(pill(shortLength(minutes), Color.WHITE, field, outline) { snoozeFor(minutes) },
                    LinearLayout.LayoutParams(0, -2, 1f).apply { if (index > 0) leftMargin = dp(10) })
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
            addView(label("Outro tempo", 13f, muted), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(18) })
            addView(LinearLayout(this@RingActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(step("−", "Diminuir 5 minutos", -5), LinearLayout.LayoutParams(dp(64), -2))
                addView(longValue, LinearLayout.LayoutParams(0, -2, 1f))
                addView(step("+", "Aumentar 5 minutos", 5), LinearLayout.LayoutParams(dp(64), -2))
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
            addView(longConfirm, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        }
        setLongMinutes(longMinutes)
        return android.widget.FrameLayout(this).apply {
            visibility = View.GONE
            setBackgroundColor(Color.argb(140, 0, 0, 0))
            isClickable = true
            setOnClickListener { hideLongSnooze() }
            // The screen draws behind the navigation bar: keep the last button above it.
            setOnApplyWindowInsetsListener { _, insets ->
                @Suppress("DEPRECATION")
                val bar = if (Build.VERSION.SDK_INT >= 30) insets.getInsets(android.view.WindowInsets.Type.navigationBars()).bottom
                    else insets.systemWindowInsetBottom
                sheet.setPadding(dp(22), dp(20), dp(22), dp(24) + bar)
                insets
            }
            addView(sheet, android.widget.FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        }
    }

    private fun shortLength(minutes: Int) = when {
        minutes < 60 -> "$minutes min"
        minutes % 60 == 0 -> "${minutes / 60} h"
        else -> "${minutes / 60} h ${minutes % 60}"
    }

    private fun setLongMinutes(minutes: Int) {
        longMinutes = minutes
        longValue.text = shortLength(minutes)
        longConfirm.text = "Soneca de ${shortLength(minutes)}"
    }

    /** While the lengths show, going back closes only them; the alarm screen stays. */
    private val closeLengths by lazy { if (Build.VERSION.SDK_INT >= 33) android.window.OnBackInvokedCallback { hideLongSnooze() } else null }

    private fun hideLongSnooze() {
        if (longPanel.visibility == View.GONE) return
        longPanel.visibility = View.GONE
        if (Build.VERSION.SDK_INT >= 33) closeLengths?.let(onBackInvokedDispatcher::unregisterOnBackInvokedCallback)
    }

    @Deprecated("Android 13 and later use closeLengths")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (closingConfirm.visibility == View.VISIBLE) return
        if (longPanel.visibility == View.VISIBLE) hideLongSnooze() else super.onBackPressed()
    }

    private fun showLongSnooze() {
        if (longPanel.visibility == View.VISIBLE) return
        if (Build.VERSION.SDK_INT >= 33) closeLengths?.let {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, it)
        }
        longPanel.alpha = 0f
        longPanel.visibility = View.VISIBLE
        longPanel.animate().alpha(1f).setDuration(180).start()
    }

    private fun snoozeFor(minutes: Int) {
        val alarm = displayed ?: return
        hideLongSnooze()
        startService(ringAction(this, SNOOZE, alarm).putExtra(EXTRA_MINUTES, minutes))
    }

    /** A soft 2-second confirmation of what the user did to the last alarm, then the screen closes. */
    private fun showClosing(message: Pair<String, String>) {
        closingShown = true
        closingHeadline.text = message.first
        closingDetail.text = message.second
        closingPanel.alpha = 0f
        closingPanel.visibility = View.VISIBLE
        content.animate().alpha(0f).setDuration(350).start()
        closingPanel.animate().alpha(1f).setDuration(350).start()
        closer.postDelayed({ closingPanel.animate().alpha(0f).setDuration(300).withEndAction { finish() }.start() }, 1_700L)
    }

    /** The list of the alarms that snoozed together. It stays until the user's OK, so none goes unnoticed. */
    private fun showSummary(summary: QueueSummary) {
        closingShown = true
        // Nothing rings anymore: the screen may turn off by itself, and the list is still there when it turns on.
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideLongSnooze()
        closingHeadline.text = summary.headline
        closingDetail.visibility = View.GONE
        closingList.removeAllViews()
        for ((name, outcome) in summary.lines) closingList.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(12), 0, dp(12))
            addView(TextView(this@RingActivity).apply {
                text = name
                textSize = 24f
                typeface = Typeface.create("sans-serif", Typeface.BOLD)
                gravity = Gravity.CENTER
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
                setTextColor(Color.WHITE)
            }, LinearLayout.LayoutParams(-1, -2))
            addView(TextView(this@RingActivity).apply {
                text = outcome
                textSize = 19f
                gravity = Gravity.CENTER
                setTextColor(Color.rgb(156, 163, 172))
            }, LinearLayout.LayoutParams(-1, -2))
        }, LinearLayout.LayoutParams(-1, -2))
        closingScroll.visibility = View.VISIBLE
        closingConfirm.visibility = View.VISIBLE
        closingPanel.setPadding(dp(32), dp(56), dp(32), dp(72))
        if (Build.VERSION.SDK_INT >= 33) waitForOk?.let {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, it)
        }
        closingPanel.alpha = 0f
        closingPanel.visibility = View.VISIBLE
        content.animate().alpha(0f).setDuration(350).start()
        closingPanel.animate().alpha(1f).setDuration(350).start()
    }

    /** The list leaves only with the OK: going back does nothing. */
    private val waitForOk by lazy { if (Build.VERSION.SDK_INT >= 33) android.window.OnBackInvokedCallback { } else null }

    private fun confirmSummary() {
        RingScreen.confirmed()
        finish()
    }

    /** Another alarm started during the confirmation: show it instead. */
    private fun hideClosing() {
        closingShown = false
        if (Build.VERSION.SDK_INT >= 33) waitForOk?.let(onBackInvokedDispatcher::unregisterOnBackInvokedCallback)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        closingDetail.visibility = View.VISIBLE
        closingScroll.visibility = View.GONE
        closingConfirm.visibility = View.GONE
        closingPanel.setPadding(dp(32), 0, dp(32), 0)
        closer.removeCallbacksAndMessages(null)
        closingPanel.animate().cancel()
        content.animate().cancel()
        closingPanel.visibility = View.GONE
        content.alpha = 1f
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()
}
