package expo.modules.lifealarm

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import org.json.JSONObject

/** The alarm whose notification was tapped, kept until the app asks for it, even if the app was closed or locked. */
internal object OpenedAlarm {
    const val SOURCE = "source"
    /** In place of an alarm: the app opens on the Air Domo panel. The app knows it by this same name. */
    const val AIR_DOMO = "air-domo"
    /** The same, on the prices, for the alarm of their list. */
    private const val AIR_DOMO_PRICES = "air-domo:precos"
    /** And this one, on "Não perturbe". */
    const val QUIET = "nao-perturbe"
    /** Where the app opens for this alarm of the panel. */
    fun placeOf(job: JSONObject) = if (domoList(job)) AIR_DOMO_PRICES else AIR_DOMO
    private fun store(context: Context) = context.getSharedPreferences("life_opened_alarm", Context.MODE_PRIVATE)

    /** Opens the app on one alarm, and snoozes it if it is [ringing]. `notice` tells apart the notifications that can be on screen together. */
    fun launch(context: Context, source: String, notice: String, ringing: RingingAlarm? = null): PendingIntent = PendingIntent.getActivity(context, 54,
        // PendingIntent identity ignores extras: bind each notification to its alarm.
        Intent(context, OpenAlarmActivity::class.java).putExtra(SOURCE, source).putExtra(EXTRA_ALARM_ID, ringing?.commandKey)
            .setData(Uri.Builder().scheme("life-alarm").authority("open").appendPath(notice).build()),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    /** Before the first unlock there is nowhere to keep it, and asking for the storage would end the process. */
    fun tapped(context: Context, source: String) {
        if (AlarmSystem.unlocked(context)) store(context).edit().putString(SOURCE, source).apply()
    }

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
        intent.getStringExtra(EXTRA_ALARM_ID)?.let { ringing ->
            runCatching { startService(Intent(this, RingService::class.java).setAction(SNOOZE).putExtra(EXTRA_ALARM_ID, ringing)) }
                .onFailure { Log.w(LOG_TAG, "Não foi possível pôr em soneca ao abrir o caso.", it) }
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
        finish()
    }
}
