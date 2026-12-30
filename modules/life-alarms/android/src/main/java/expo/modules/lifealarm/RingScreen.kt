package expo.modules.lifealarm

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log

internal const val DISMISS = "life.alarm.DISMISS"
internal const val SNOOZE = "life.alarm.SNOOZE"
/** The volume keys: snooze the ringing alarm and the queued ones with the standard sound together. */
internal const val SNOOZE_ALL = "life.alarm.SNOOZE_ALL"
/**
 * The gesture on the screen, left and then down, or the notification's "Soneca All": every queued alarm snoozes,
 * also those with their own tone. With [EXTRA_MINUTES] (left, down and right), all of them for that longer time.
 */
internal const val SNOOZE_QUEUE = "life.alarm.SNOOZE_QUEUE"
/** The alarm that rings already left the queue, as nothing waits for the host anymore, its commitment was finished or "Não perturbe" was turned on: it stops. */
internal const val SOLVED = "life.alarm.SOLVED"
/** The queue behind the alarm that rings changed, or the user swiped its notification away: both are shown as they are now. */
internal const val REFRESH = "life.alarm.REFRESH"
internal const val OPEN_FULL_SCREEN = "life.alarm.FULL_SCREEN"
internal const val OPEN_FROM_NOTIFICATION = "life.alarm.OPEN"
internal const val OPEN_DIRECTLY = "life.alarm.DIRECT"
internal const val EXTRA_ALARM_ID = "alarm_id"
internal const val EXTRA_MINUTES = "minutes"
/** The limits of the hours and minutes of a longer snooze on the alarm screen. */
internal const val MIN_LONG_SNOOZE = 5
internal const val MAX_LONG_SNOOZE = 12 * 60

/**
 * What the alarm service and the alarm screen share. The commands of the service and the callbacks of the screen run on the
 * same main thread.
 */
internal object RingScreen {
    var lastShownKey: String? = null
    /** Set just before the queue empties after the user's own action, for the screen's closing message. */
    var closing: Pair<String, String>? = null
    /**
     * What happened to each alarm of the queue. Once two or more were handled on the screen the list waits for the user's
     * OK, even if other alarms ring first; otherwise it goes away with the queue.
     */
    val outcomes = mutableListOf<TurnOutcome>()
    var mustConfirm = false
    /** Whether the alarm screen is open on the display. */
    var visible = false
    /** The queue emptied: the list of [outcomes] waits for the OK. */
    var summary = false
    fun confirmed() {
        outcomes.clear()
        mustConfirm = false
        summary = false
    }
    val listeners = mutableSetOf<(RingingAlarm?) -> Unit>()
    /** Changed only on the main thread; the queue also reads it from the others, to know if something rings. */
    @Volatile var alarm: RingingAlarm? = null
        set(value) {
            field = value
            listeners.toList().forEach { it(value) }
        }
    /** Another alarm joined or left the queue: the screen updates how many wait. */
    fun refresh() = listeners.toList().forEach { it(alarm) }
    /** How many alarms the notification of the ring counts in the queue, the ringing one included. */
    var counted = 0
    /** Changed outside the service: one that lost its turn stops, and of the others the notification and the screen count again how many wait. */
    fun followQueue(context: Context) = Handler(Looper.getMainLooper()).post {
        val ringing = alarm ?: return@post
        runCatching {
            if (!AlarmQueue.rings(context, ringing)) context.startService(ringAction(context, SOLVED, ringing))
            else if (AlarmQueue.queued(context) != counted) context.startService(ringAction(context, REFRESH, ringing))
        }
            .onFailure { Log.w(LOG_TAG, "Não foi possível atualizar o toque com a fila de agora.", it) }
    }
}

internal fun ringAction(context: Context, action: String, alarm: RingingAlarm, minutes: Int? = null): Intent =
    Intent(context, RingService::class.java).setAction(action)
        // PendingIntent identity ignores extras. Include the ID so an old button stays bound to its alarm.
        .setData(Uri.Builder().scheme("life-alarm").authority("ring").appendPath(alarm.commandKey)
            .apply { if (minutes != null) appendPath(minutes.toString()) }.build())
        .putExtra(EXTRA_ALARM_ID, alarm.commandKey).apply { if (minutes != null) putExtra(EXTRA_MINUTES, minutes) }

internal fun screenIntent(context: Context, action: String, alarm: RingingAlarm): Intent =
    Intent(context, RingActivity::class.java).setAction(action)
        .setData(Uri.Builder().scheme("life-alarm").authority("screen").appendPath(alarm.commandKey).build())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
