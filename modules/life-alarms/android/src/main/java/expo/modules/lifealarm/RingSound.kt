package expo.modules.lifealarm

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import org.json.JSONObject
import java.util.concurrent.Executors

/** How long the alarm sounds over music, at the alarm volume the user chose, before it only vibrates. */
private const val OVER_MUSIC_MILLIS = 10_000L
private val toneLoader = Executors.newFixedThreadPool(2)

/** The sound and the vibration of the alarm that rings. [stop] ends one turn before the next [start]. */
internal class RingSound(private val context: Context) {
    private val handler = Handler(Looper.getMainLooper())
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
                AlarmDiagnostics.mark(context, "audioAt")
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

    /** [quiet]: this turn only vibrates. A tone that fails gives way to the standard one, and then to a plain beep. */
    fun start(alarm: RingingAlarm, quiet: Boolean) {
        toneLoader.execute { runCatching { TonePreview.stop() } }
        rampStartedAt = SystemClock.elapsedRealtime()
        rampMillis = alarm.job.optInt("rampSeconds", 0).coerceIn(0, 600) * 1000L
        if (!quiet && alarm.job.optString("sound") != "silent") {
            if (runCatching { context.getSystemService(AudioManager::class.java).isMusicActive }.getOrDefault(false)) soundOverMusic(silence = !domoAlarm(alarm.job))
            runCatching { startAudio(alarm) }.onFailure {
                AlarmDiagnostics.failure(context, "Início do áudio", it)
                startFallbackTone()
            }
        }
        if (quiet || alarm.job.optBoolean("vibrate")) {
            runCatching { vibrateAlarm() }.onSuccess { AlarmDiagnostics.mark(context, "vibrationAt") }
                .onFailure { AlarmDiagnostics.failure(context, "Vibração", it) }
        }
    }

    fun stop() {
        silenceAudio()
        runCatching { vibrator()?.cancel() }
    }

    private fun startAudio(alarm: RingingAlarm) {
        val preferred = domoTone(alarm.job) ?: alarm.job.optString("toneUri").takeIf { alarm.job.optString("sound") == "custom" && it.isNotBlank() }
            ?.let(Uri::parse)
        val defaultTone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        playTone(preferred ?: defaultTone, defaultTone.takeIf { preferred != null && preferred != it })
    }

    /** The panel's alarms have sounds of their own, inside the app, so a payment is told apart without looking. */
    private fun domoTone(job: JSONObject): Uri? {
        val sound = when (job.optString(DOMO)) {
            "" -> return null
            DOMO_PAYMENT -> R.raw.domo_pagamento
            else -> R.raw.domo_aprovar
        }
        return Uri.parse("android.resource://${context.packageName}/$sound")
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
            AlarmDiagnostics.failure(context, "Arquivo de toque · usando reserva", error)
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
                    media.setWakeMode(context, PowerManager.PARTIAL_WAKE_LOCK)
                    media.setDataSource(context, uri)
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
                            AlarmDiagnostics.mark(context, "audioAt")
                        } catch (error: RuntimeException) { recover(error) }
                    }
                }, onFailure = ::recover)
            }
        }
    }

    private fun startFallbackTone() {
        // Use the alarm-volume stream if a custom or system audio file cannot be opened.
        fallbackTone = runCatching { ToneGenerator(AudioManager.STREAM_ALARM, 80) }
            .onFailure { AlarmDiagnostics.failure(context, "Som de reserva", it) }.getOrNull()
        if (fallbackTone != null) handler.post(pulse)
    }

    /**
     * Music is playing (Spotify, WhatsApp audio or any other app): nothing is paused. The alarm skips the
     * gradual rise and starts at 100% of the alarm volume the user set in Android, which stays untouched.
     * After [OVER_MUSIC_MILLIS] it goes quiet and keeps vibrating as configured, unless it must not go unnoticed ([silence] false).
     */
    private fun soundOverMusic(silence: Boolean) {
        rampMillis = 0
        AlarmDiagnostics.mark(context, "overMusicAt")
        if (!silence) return
        musicSilence = Runnable {
            musicSilence = null
            silenceAudio()
            AlarmDiagnostics.mark(context, "overMusicSilencedAt")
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

    @Suppress("DEPRECATION")
    private fun vibrator(): Vibrator? = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(VibratorManager::class.java).defaultVibrator
        else context.getSystemService(Vibrator::class.java)
}
