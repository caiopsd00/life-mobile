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
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors
import kotlin.math.roundToInt

private const val DISMISS = "life.alarm.DISMISS"
private const val SNOOZE = "life.alarm.SNOOZE"
private const val OPEN_FULL_SCREEN = "life.alarm.FULL_SCREEN"
private const val OPEN_FROM_NOTIFICATION = "life.alarm.OPEN"
private const val OPEN_DIRECTLY = "life.alarm.DIRECT"
private const val EXTRA_ALARM_ID = "alarm_id"
private const val PREPARING_NOTIFICATION_ID = 820
private const val FIRST_RING_NOTIFICATION_ID = 821
/** How long the alarm sounds over music, at the alarm volume the user chose, before it only vibrates. */
private const val OVER_MUSIC_MILLIS = 10_000L
private val toneLoader = Executors.newFixedThreadPool(2)

// Service commands and activity lifecycle callbacks run on the same main thread.
private object RingScreen {
    var lastShownKey: String? = null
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

    @Suppress("DEPRECATION")
    private fun vibrator(): Vibrator? = if (Build.VERSION.SDK_INT >= 31) getSystemService(VibratorManager::class.java).defaultVibrator else getSystemService(Vibrator::class.java)
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AlarmDiagnostics.recordCrashes(this)
        AlarmQueue.ensureChannels(this)
    }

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
        val snooze = PendingIntent.getService(this, 0, ringAction(this, SNOOZE, alarm), flags)
        val dismiss = PendingIntent.getService(this, 0, ringAction(this, DISMISS, alarm), flags)
        @Suppress("DEPRECATION")
        fun base(): Notification.Builder {
            val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, AlarmQueue.channel(this, ALARM))
                else Notification.Builder(this).setPriority(Notification.PRIORITY_MAX)
            if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            return builder.setSmallIcon(R.drawable.life_notification).setContentTitle("Despertador · Life")
                .setFullScreenIntent(automatic, true).setCategory(Notification.CATEGORY_ALARM).setOngoing(true).setContentIntent(tapped)
                .addAction(Notification.Action.Builder(null, "Soneca", snooze).build())
                .addAction(Notification.Action.Builder(null, "Desativar", dismiss).build())
        }
        // When personal content is hidden, keep the two controls on the
        // lock screen without including the event or alarm name.
        val publicVersion = base().setVisibility(Notification.VISIBILITY_PUBLIC).build()
        // Android applies the user's grant and can retain actionable heads-up
        // presentation when the full-screen launch is denied.
        return base().setPublicVersion(publicVersion)
            .setLargeIcon(Icon.createWithResource(this, applicationInfo.icon))
            .setContentText(alarm.title)
            .setStyle(Notification.BigTextStyle().bigText(alarm.title))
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
                Log.w("LifeAlarms", "Tipo de serviço de alarme indisponível.", error)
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

    private fun startNext() {
        var next = AlarmQueue.next(this)
        while (next != null && next.job.getLong(RING_UNTIL) <= System.currentTimeMillis()) {
            AlarmQueue.finish(this, next.job, snooze = true)
            next = AlarmQueue.next(this)
        }
        if (next == null) {
            RingScreen.alarm = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        val alarm = next
        current = alarm
        AlarmDiagnostics.beginTurn(this, alarm.commandKey)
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
        if (alarm.job.optString("sound") != "silent") {
            if (runCatching { getSystemService(AudioManager::class.java).isMusicActive }.getOrDefault(false)) soundOverMusic(alarm)
            runCatching { startAudio(alarm) }.onFailure {
                AlarmDiagnostics.failure(this, "Início do áudio", it)
                startFallbackTone()
            }
        }
        if (alarm.job.optBoolean("vibrate")) {
            runCatching { vibrateAlarm() }.onSuccess { AlarmDiagnostics.mark(this, "vibrationAt") }
                .onFailure { AlarmDiagnostics.failure(this, "Vibração", it) }
        }
        runCatching {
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

    private fun finishTurn(alarm: RingingAlarm, snoozed: Boolean) {
        try {
            AlarmQueue.finish(this, alarm.job, snooze = snoozed)
        } catch (error: RuntimeException) {
            Log.e("LifeAlarms", "Não foi possível concluir o disparo. A fila será recuperada.", error)
            stopSignals()
            current = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        current = null
        stopSignals()
        startNext()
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
                SNOOZE, DISMISS -> {
                    val key = intent.getStringExtra(EXTRA_ALARM_ID)
                    val alarm = current ?: AlarmQueue.next(this)
                    if (alarm != null && alarm.commandKey == key) finishTurn(alarm, snoozed = intent.action == SNOOZE)
                    else if (current == null) startNext()
                }
                else -> if (current == null) startNext()
                    else if (intent?.action == RESUME_RINGING) AlarmQueue.collect(this, ALARM)
            }
            return START_STICKY
        } catch (error: RuntimeException) {
            Log.e("LifeAlarms", "Falha no início do toque. A fila tentará recuperar o disparo.", error)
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
    private lateinit var date: TextView
    private lateinit var slider: AlarmSlider
    private lateinit var hint: TextView
    private var displayed: RingingAlarm? = null
    private val render: (RingingAlarm?) -> Unit = { alarm ->
        val changed = displayed?.commandKey != alarm?.commandKey
        displayed = alarm
        if (alarm == null) {
            finish()
        } else {
            if (hasWindowFocus()) recordFocus(alarm)
            title.text = alarm.title
            title.visibility = if (alarm.title.isBlank()) View.GONE else View.VISIBLE
            date.text = DateFormat.getDateInstance(DateFormat.FULL).format(Date()).replaceFirstChar { it.uppercase() }
            val snooze = alarm.job.optInt("snooze", 10).coerceIn(1, 24 * 60 - 1)
            val snoozeText = if (snooze % 60 == 0) "${snooze / 60} h" else if (snooze > 60) "${snooze / 60} h ${snooze % 60} min" else "$snooze min"
            hint.text = "Deslize para a esquerda para soneca de $snoozeText ou para a direita para desativar"
            slider.onSnooze = { startService(ringAction(this, SNOOZE, alarm)) }
            slider.onDismiss = { startService(ringAction(this, DISMISS, alarm)) }
            if (changed) slider.reset()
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

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            addView(ImageView(this@RingActivity).apply {
                setImageResource(applicationInfo.icon)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(dp(26), dp(26)))
            addView(TextView(this@RingActivity).apply {
                text = "Despertador"
                textSize = 15f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(lime)
                setPadding(dp(8), 0, 0, 0)
            })
        }
        date = TextView(this).apply {
            textSize = 17f
            gravity = Gravity.CENTER
            setTextColor(muted)
        }
        // The current time is the largest element on the screen, as on a bedside clock.
        val clock = android.widget.TextClock(this).apply {
            format24Hour = "HH:mm"
            format12Hour = "h:mm"
            textSize = 104f
            typeface = Typeface.create("sans-serif-light", Typeface.NORMAL)
            letterSpacing = -0.02f
            includeFontPadding = false
            gravity = Gravity.CENTER
            maxLines = 1
            setTextColor(Color.WHITE)
        }
        // In 12-hour mode a small AM/PM sits beside the time; in 24-hour mode it stays empty.
        val meridiem = android.widget.TextClock(this).apply {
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
            textSize = 28f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.rgb(236, 238, 240))
            setPadding(0, dp(6), 0, 0)
        }
        slider = AlarmSlider(this)
        hint = TextView(this).apply {
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(muted)
            setPadding(dp(8), dp(14), dp(8), 0)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        val main = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(date, LinearLayout.LayoutParams(-1, -2))
            addView(time, LinearLayout.LayoutParams(-1, -2))
            addView(title, LinearLayout.LayoutParams(-1, -2))
            addView(slider, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(44) })
            addView(hint, LinearLayout.LayoutParams(-1, -2))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
            addView(header, LinearLayout.LayoutParams(-1, -2))
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 1f))
            addView(main, LinearLayout.LayoutParams(-1, -2))
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 1.15f))
        }
        setContentView(ScrollView(this).apply {
            isFillViewport = true
            // A soft glow behind the time keeps the dark screen easy on waking eyes.
            background = android.graphics.drawable.GradientDrawable().apply {
                gradientType = android.graphics.drawable.GradientDrawable.RADIAL_GRADIENT
                colors = intArrayOf(Color.rgb(38, 44, 22), backdrop)
                gradientRadius = resources.displayMetrics.widthPixels * 0.9f
                setGradientCenter(0.5f, 0.42f)
            }
            addView(root)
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
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            startService(ringAction(this, SNOOZE, alarm))
        }
        // Consume the release and repeats so holding a key cannot snooze the next turn.
        return true
    }

    override fun onStart() {
        super.onStart()
        attach(intent)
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
        RingScreen.listeners.remove(render)
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()
}
