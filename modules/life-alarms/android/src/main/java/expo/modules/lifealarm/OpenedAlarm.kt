package expo.modules.lifealarm

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/** The alarm whose notification was tapped, kept until the app asks for it, even if the app was closed or locked. */
internal object OpenedAlarm {
    const val SOURCE = "source"
    /** In place of an alarm: the app opens on the Air Domo panel. The app knows it by this same name. */
    const val AIR_DOMO = "air-domo"
    private fun store(context: Context) = context.getSharedPreferences("life_opened_alarm", Context.MODE_PRIVATE)

    /** Opens the app on one alarm. `notice` tells apart the notifications that can be on screen together. */
    fun launch(context: Context, source: String, notice: String): PendingIntent = PendingIntent.getActivity(context, 54,
        // PendingIntent identity ignores extras: bind each notification to its alarm.
        Intent(context, OpenAlarmActivity::class.java).putExtra(SOURCE, source)
            .setData(Uri.Builder().scheme("life-alarm").authority("open").appendPath(notice).build()),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun tapped(context: Context, source: String) = store(context).edit().putString(SOURCE, source).apply()

    /** The tapped alarm, once. */
    @Synchronized fun take(context: Context): String? {
        val source = store(context).getString(SOURCE, null) ?: return null
        store(context).edit().remove(SOURCE).apply()
        return source
    }
}

/**
 * Records the tap and opens the app, with no screen of its own. The app's activity cannot tell the tap by itself:
 * when Android ended the process in the background, the new intent arrives before React Native can receive it.
 */
class OpenAlarmActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        intent.getStringExtra(OpenedAlarm.SOURCE)?.let { OpenedAlarm.tapped(this, it) }
        packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
        finish()
    }
}
