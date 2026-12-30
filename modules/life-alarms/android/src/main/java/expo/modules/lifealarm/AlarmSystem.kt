package expo.modules.lifealarm

import android.Manifest
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.UserManager
import android.provider.Settings

/** What the alerts need from Android: the notification channels, the permissions and the way into the app. */
internal object AlarmSystem {
    /** Of "Não perturbe", which never makes a sound. */
    const val QUIET_CHANNEL = "life_quiet"

    /** How many times the phone started. */
    fun starts(c: Context) = Settings.Global.getInt(c.contentResolver, Settings.Global.BOOT_COUNT, 0)
    fun unlocked(c: Context) = c.getSystemService(UserManager::class.java).isUserUnlocked

    fun launch(c: Context): PendingIntent? = c.packageManager.getLaunchIntentForPackage(c.packageName)?.let {
        PendingIntent.getActivity(c, 52, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    fun notify(c: Context) = c.getSystemService(NotificationManager::class.java)
    fun channel(c: Context, mode: String): String {
        val legacy = if (mode == ALARM) "vida_alarm" else "vida_agenda"
        // Android keeps each user's notification settings attached to the original channel ID.
        if (Build.VERSION.SDK_INT >= 26 && notify(c).getNotificationChannel(legacy) != null) return legacy
        return if (mode == ALARM) "life_alarm" else "life_agenda"
    }
    fun exact(m: AlarmManager) = Build.VERSION.SDK_INT < 31 || m.canScheduleExactAlarms()
    private fun notes(c: Context) = notify(c).areNotificationsEnabled()
    // "Appear on top" is the only grant that lets a background app open its
    // own alarm screen when System UI keeps the full-screen intent as a banner.
    fun canOpenOverApps(c: Context) = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c)
    fun status(c: Context): Map<String, Boolean> {
        ensureChannels(c)
        val n = notify(c)
        val alarmImportance = if (Build.VERSION.SDK_INT < 26) NotificationManager.IMPORTANCE_HIGH
            else n.getNotificationChannel(channel(c, ALARM))?.importance ?: NotificationManager.IMPORTANCE_NONE
        val reminderChannel = Build.VERSION.SDK_INT < 26 || (n.getNotificationChannel(channel(c, REMINDER))?.importance ?: 0) > 0
        return mapOf("exact" to exact(c.getSystemService(AlarmManager::class.java)), "notifications" to notes(c),
            "alarmChannel" to (alarmImportance > NotificationManager.IMPORTANCE_NONE),
            "alarmHeadsUp" to (alarmImportance >= NotificationManager.IMPORTANCE_HIGH), "reminderChannel" to reminderChannel,
            "backgroundAllowed" to (Build.VERSION.SDK_INT < 28 || !c.getSystemService(ActivityManager::class.java).isBackgroundRestricted),
            "fullScreen" to (Build.VERSION.SDK_INT < 34 || n.canUseFullScreenIntent()),
            "overlay" to canOpenOverApps(c),
            "bootReceiver" to (c.checkSelfPermission(Manifest.permission.RECEIVE_BOOT_COMPLETED) == PackageManager.PERMISSION_GRANTED))
    }

    fun ensureChannels(c: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = notify(c)
            val alarm = channel(c, ALARM)
            val reminder = channel(c, REMINDER)
            if (manager.getNotificationChannel(alarm) == null) manager.createNotificationChannel(NotificationChannel(alarm, "Despertadores", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            })
            if (manager.getNotificationChannel(reminder) == null)
                manager.createNotificationChannel(NotificationChannel(reminder, "Lembretes da agenda", NotificationManager.IMPORTANCE_DEFAULT))
            if (manager.getNotificationChannel(QUIET_CHANNEL) == null) manager.createNotificationChannel(NotificationChannel(QUIET_CHANNEL, "Não perturbe", NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            })
        }
    }
}
