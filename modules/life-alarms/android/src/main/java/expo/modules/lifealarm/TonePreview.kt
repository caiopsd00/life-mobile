package expo.modules.lifealarm

import android.content.Context
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri

/** The sound the user is listening to while choosing one, played once at the alarm volume. One at a time. */
internal object TonePreview {
    private var playing: Ringtone? = null

    /** Opening a sound can take a while: call both away from the main thread. [uri]: none plays the system's alarm sound. */
    @Synchronized fun play(context: Context, uri: Uri?) {
        stop()
        val sound = uri ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: return
        playing = RingtoneManager.getRingtone(context.applicationContext, sound)?.apply {
            audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            play()
        }
    }

    @Synchronized fun stop() {
        playing?.stop()
        playing = null
    }
}
