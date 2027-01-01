package expo.modules.lifealarm

import android.app.ActivityOptions
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import android.text.SpannableString
import android.text.Spanned
import android.text.format.DateFormat
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import java.util.Date

/** What the notifications of the panel's alarms offer: a short snooze and the panel. */
internal const val PANEL_SNOOZE = 5
internal const val OPEN_PANEL = "Abrir painel"
private const val RING_GROUP = "life.group.ringing"

/** "Academia  +2": the alarms waiting behind the one that rings, in the Life's lime so they stand out. */
private fun withQueue(title: String, waiting: Int): CharSequence {
    if (waiting <= 0) return title
    val badge = "+$waiting"
    return SpannableString("$title  $badge").apply {
        val start = length - badge.length
        setSpan(ForegroundColorSpan(RingColors.LIME), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        setSpan(StyleSpan(Typeface.BOLD), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}

/** When the alarm that rings only now was due, for the screen and the notification. */
internal fun missedText(context: Context, alarm: RingingAlarm): String? =
    alarm.missedAt?.let { missedText(it, Date(), DateFormat.getTimeFormat(context), DateFormat.getMediumDateFormat(context)) }

/**
 * The notification of the alarm that rings: it opens the alarm screen and has the same actions, for when the screen did not
 * open. [queued]: how many alarms are in the queue, this one included.
 */
internal fun ringNotification(context: Context, alarm: RingingAlarm, queued: Int): Notification {
    val flags = PendingIntent.FLAG_IMMUTABLE
    fun displayIntent(action: String) = screenIntent(context, action, alarm)
    // Only the immutable intent for the native alarm screen may launch from
    // the background. System UI still applies the full-screen permission.
    val launchOptions = if (Build.VERSION.SDK_INT >= 35) ActivityOptions.makeBasic().apply {
        @Suppress("DEPRECATION")
        setPendingIntentCreatorBackgroundActivityStartMode(
            if (Build.VERSION.SDK_INT >= 36) ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
            else ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
        )
    }.toBundle() else null
    val automatic = PendingIntent.getActivity(context, 0, displayIntent(OPEN_FULL_SCREEN), flags, launchOptions)
    val tapped = PendingIntent.getActivity(context, 0, displayIntent(OPEN_FROM_NOTIFICATION), flags)
    fun service(action: String, minutes: Int? = null) = PendingIntent.getService(context, 0, ringAction(context, action, alarm, minutes), flags)
    val standard = snoozeMinutes(alarm.job)
    // With a single alarm, "all" would repeat "Soneca": the middle button is a longer snooze instead.
    val waiting = queued - 1
    // Nothing here ends the panel's alarm: its case opens and the alarm snoozes, or it waits longer. Only the panel ends it.
    val case = if (domoAlarm(alarm.job)) OpenedAlarm.launch(context, OpenedAlarm.placeOf(alarm.job), alarm.commandKey, ringing = alarm) else null
    val list = domoList(alarm.job)
    val actions = if (case != null) listOf("Soneca $PANEL_SNOOZE min" to service(SNOOZE, PANEL_SNOOZE), OPEN_PANEL to case)
        else listOf("Soneca" to service(SNOOZE), if (waiting > 0) "Soneca All" to service(SNOOZE_QUEUE) else "+30 min" to service(SNOOZE, 30),
        "Desativar" to service(DISMISS))
    // Three buttons leave no room for the length, so the text carries it.
    val text = if (case != null) "Toca até você ${if (list) "responder todas as noites" else "resolver no painel"}"
        else listOfNotNull(missedText(context, alarm), "Soneca de ${snoozeLength(standard)}").joinToString(" · ")
    @Suppress("DEPRECATION")
    fun base(): Notification.Builder {
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, AlarmSystem.channel(context, ALARM))
            else Notification.Builder(context).setPriority(Notification.PRIORITY_MAX)
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        // With the alarm screen open, a banner would only cover it: the notification waits in the shade.
        if (RingScreen.visible && Build.VERSION.SDK_INT >= 26) {
            builder.setGroup(RING_GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        }
        return builder.setSmallIcon(R.drawable.life_notification).setContentTitle(withQueue("Despertador · Life", waiting))
            .setColor(RingColors.LIME).setOnlyAlertOnce(true).setFullScreenIntent(automatic, true).setCategory(Notification.CATEGORY_ALARM).setOngoing(true).setContentIntent(case ?: tapped)
            // Since Android 14 an unlocked phone lets the user swipe even this one away: it comes back, as the sound goes on.
            .setDeleteIntent(service(REFRESH))
            .apply { for ((label, intent) in actions) addAction(Notification.Action.Builder(null, label, intent).build()) }
    }
    // When personal content is hidden, keep the two controls on the
    // lock screen without including the event or alarm name.
    val publicVersion = base().setVisibility(Notification.VISIBILITY_PUBLIC).build()
    // Android applies the user's grant and can retain actionable heads-up
    // presentation when the full-screen launch is denied.
    return base().setPublicVersion(publicVersion)
        .setLargeIcon(Icon.createWithResource(context, context.applicationInfo.icon))
        .setContentTitle(withQueue(alarm.title.ifBlank { "Despertador" }, waiting)).setContentText(text)
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setVisibility(Notification.VISIBILITY_PRIVATE).build()
}
