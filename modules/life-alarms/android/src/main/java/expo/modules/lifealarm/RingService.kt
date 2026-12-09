package expo.modules.lifealarm

import android.app.Activity
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.text.TextUtils
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.DateFormat
import java.util.Date
import kotlin.math.roundToInt

private const val DISMISS = "life.alarm.DISMISS"
private const val SNOOZE = "life.alarm.SNOOZE"
private const val EXTRA_ALARM_ID = "alarm_id"
private const val FIRST_RING_NOTIFICATION_ID = 821

// Service commands and activity lifecycle callbacks run on the same main thread.
private object RingScreen {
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

class RingService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var current: RingingAlarm? = null
    private var audio: MediaPlayer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var timeout: Runnable? = null
    private var latestStartId = 0
    private var notificationId = FIRST_RING_NOTIFICATION_ID

    @Suppress("DEPRECATION")
    private fun vibrator(): Vibrator? = if (Build.VERSION.SDK_INT >= 31) getSystemService(VibratorManager::class.java).defaultVibrator else getSystemService(Vibrator::class.java)
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AlarmQueue.ensureChannels(this)
    }

    private fun ringNotification(alarm: RingingAlarm): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE
        val display = PendingIntent.getActivity(this, FIRST_RING_NOTIFICATION_ID,
            Intent(this, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val snooze = PendingIntent.getService(this, 0, ringAction(this, SNOOZE, alarm), flags)
        val dismiss = PendingIntent.getService(this, 0, ringAction(this, DISMISS, alarm), flags)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, AlarmQueue.channel(this, ALARM))
            else Notification.Builder(this).setPriority(Notification.PRIORITY_MAX)
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Despertador · Life").setContentText(alarm.title)
            .setStyle(Notification.BigTextStyle().bigText(alarm.title))
            .setCategory(Notification.CATEGORY_ALARM).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOngoing(true).setContentIntent(display).setFullScreenIntent(display, true).setDeleteIntent(dismiss)
            .addAction(Notification.Action.Builder(null, "Soneca", snooze).build())
            .addAction(Notification.Action.Builder(null, "Desativar", dismiss).build()).build()
    }

    private fun startAudio(alarm: RingingAlarm) {
        val job = alarm.job
        val sound = job.optString("sound")
        val fallback = RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        val custom = if (sound == "custom") job.optString("toneUri").takeIf { it.isNotBlank() }?.let(Uri::parse) else null
        val player = MediaPlayer()
        audio = player
        try {
            player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            player.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK)
            try {
                player.setDataSource(this, custom ?: fallback)
            } catch (error: Exception) {
                if (custom == null) throw error
                player.reset()
                player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
                player.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK)
                player.setDataSource(this, fallback)
            }
            player.isLooping = true
            player.setOnPreparedListener { if (audio === it) it.start() }
            player.prepareAsync()
        } catch (_: Exception) {
            player.release()
            audio = null
        }
    }

    private fun startNext(promoteIfEmpty: Boolean = false) {
        var next = AlarmQueue.next(this)
        while (next != null && next.job.getLong(RING_UNTIL) <= System.currentTimeMillis()) {
            AlarmQueue.finish(this, next.job, snooze = true)
            next = AlarmQueue.next(this)
        }
        if (next == null) {
            // A concurrent edit can cancel the last queued item between the
            // receiver starting a foreground service and this command arriving.
            if (promoteIfEmpty && Build.VERSION.SDK_INT >= 26) {
                startForeground(notificationId, Notification.Builder(this, AlarmQueue.channel(this, ALARM))
                    .setSmallIcon(android.R.drawable.ic_lock_idle_alarm).setContentTitle("Life").build())
            }
            RingScreen.alarm = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(latestStartId)
            return
        }
        val alarm = next
        current = alarm
        RingScreen.alarm = alarm
        val remaining = (alarm.job.getLong(RING_UNTIL) - System.currentTimeMillis()).coerceAtLeast(1)
        // A fresh ID gives each turn its own full-screen notification.
        val id = notificationId++
        startForeground(id, ringNotification(alarm))
        AlarmQueue.presented(this, alarm.job)
        if (id > FIRST_RING_NOTIFICATION_ID) AlarmQueue.notify(this).cancel(id - 1)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Life:RingTimeout")
            .apply { acquire(remaining + 5_000L) }
        timeout = Runnable { finishTurn(alarm, snoozed = true) }.also { handler.postDelayed(it, remaining) }
        if (alarm.job.optString("sound") != "silent") startAudio(alarm)
        if (alarm.job.optBoolean("vibrate")) {
            val pattern = longArrayOf(0, 550, 550)
            @Suppress("DEPRECATION")
            if (Build.VERSION.SDK_INT >= 26) vibrator()?.vibrate(VibrationEffect.createWaveform(pattern, 0))
            else vibrator()?.vibrate(pattern, 0)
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
        timeout?.let(handler::removeCallbacks)
        timeout = null
        audio?.release()
        audio = null
        vibrator()?.cancel()
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId = startId
        when (intent?.action) {
            SNOOZE, DISMISS -> {
                val key = intent.getStringExtra(EXTRA_ALARM_ID)
                val alarm = current ?: AlarmQueue.next(this)
                if (alarm != null && alarm.commandKey == key) finishTurn(alarm, snoozed = intent.action == SNOOZE)
                else if (current == null) startNext()
            }
            else -> if (current == null) startNext(promoteIfEmpty = intent?.action == RESUME_RINGING)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopSignals()
        RingScreen.alarm = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}

class RingActivity : Activity() {
    private lateinit var title: TextView
    private lateinit var time: TextView
    private lateinit var snooze: Button
    private lateinit var dismiss: Button
    private val render: (RingingAlarm?) -> Unit = { alarm ->
        if (alarm == null) {
            finish()
        } else {
            title.text = alarm.title
            time.text = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(alarm.at))
            snooze.setOnClickListener { startService(ringAction(this, SNOOZE, alarm)) }
            dismiss.setOnClickListener { startService(ringAction(this, DISMISS, alarm)) }
        }
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.apply {
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsets.Type.systemBars())
            }
        } else {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }

        val lime = Color.rgb(202, 226, 17)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(32), dp(24), dp(32))
        }
        root.addView(TextView(this).apply {
            text = "LIFE · DESPERTADOR"
            textSize = 15f
            gravity = Gravity.CENTER
            setTextColor(lime)
        })
        title = TextView(this).apply {
            textSize = 40f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            maxLines = 4
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.WHITE)
            setPadding(0, dp(22), 0, 0)
        }
        time = TextView(this).apply {
            textSize = 64f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setPadding(0, dp(6), 0, dp(34))
        }
        root.addView(title, LinearLayout.LayoutParams(-1, -2))
        root.addView(time)
        snooze = ringButton("Soneca", lime, Color.BLACK)
        dismiss = ringButton("Desativar", Color.rgb(43, 48, 54), Color.WHITE)
        root.addView(snooze, LinearLayout.LayoutParams(-1, -2))
        root.addView(dismiss, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        setContentView(ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.rgb(21, 23, 25))
            addView(root)
        })
    }

    override fun onStart() {
        super.onStart()
        RingScreen.listeners.add(render)
        render(RingScreen.alarm)
    }

    override fun onStop() {
        RingScreen.listeners.remove(render)
        super.onStop()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

    private fun ringButton(label: String, background: Int, foreground: Int) = Button(this).apply {
        text = label
        textSize = 22f
        isAllCaps = false
        minHeight = dp(76)
        backgroundTintList = ColorStateList.valueOf(background)
        setTextColor(foreground)
    }
}
