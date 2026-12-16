package expo.modules.lifealarm

import android.content.Context

/**
 * Where the queue is kept. The plan opens even before the first unlock of the phone, so it has no text of the user; the
 * [details], with the titles, open only after it.
 */
internal object AlarmStorage {
    private const val QUEUE = "life_alarm_queue"
    /** The storage of the first versions, read once to bring the plan over. */
    const val LEGACY = "vida_alarm_queue"

    fun plan(c: Context, name: String = QUEUE) =
        c.createDeviceProtectedStorageContext().getSharedPreferences(name, Context.MODE_PRIVATE)

    fun details(c: Context, name: String = QUEUE) =
        c.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)
}
