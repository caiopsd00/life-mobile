package expo.modules.lifealarm

import android.content.Context
import android.content.SharedPreferences
import android.util.Log

internal object AlarmDiagnostics {
    private fun prefs(context: Context) = context.createDeviceProtectedStorageContext()
        .getSharedPreferences("life_alarm_diagnostics", Context.MODE_PRIVATE)

    private inline fun record(context: Context, write: (SharedPreferences) -> Unit) {
        try { write(prefs(context)) }
        catch (error: RuntimeException) { Log.w(LOG_TAG, "Não foi possível registrar o diagnóstico.", error) }
    }

    fun armed(context: Context, at: Long?) = record(context) { saved ->
        if (saved.getLong("armedFor", 0) == (at ?: 0)) return@record
        val edit = saved.edit().putLong("armedFor", at ?: 0)
        if (at != null) edit.putLong("lastArmedFor", at)
        edit.apply()
    }

    fun mark(context: Context, stage: String) = record(context) { saved ->
        saved.edit().putLong(stage, System.currentTimeMillis()).apply()
    }

    fun markOnce(context: Context, key: String, stage: String) = record(context) { saved ->
        if (saved.getString("turn", null) == key && !saved.contains(stage)) {
            saved.edit().putLong(stage, System.currentTimeMillis()).apply()
        }
    }

    fun beginTurn(context: Context, key: String) = record(context) { saved ->
        // Keep the evidence if Android restores the same turn after killing the process.
        if (saved.getString("turn", null) == key) return@record
        saved.edit().putString("turn", key).remove("ringingAt").remove("audioAt").remove("vibrationAt")
            .remove("screenAt").remove("activityCreatedAt").remove("screenRequestAt").remove("automaticScreenAt").remove("directRequestAt").remove("directScreenAt")
            .remove("screenConditions").remove("failureAt").remove("failure").apply()
    }

    fun screenRequest(context: Context, conditions: String) = record(context) { saved ->
        saved.edit().putLong("screenRequestAt", System.currentTimeMillis()).putString("screenConditions", conditions).apply()
    }

    fun note(context: Context, message: String) = record(context) { saved ->
        saved.edit().putLong("failureAt", System.currentTimeMillis()).putString("failure", message).apply()
    }

    fun failure(context: Context, stage: String, error: Throwable) {
        Log.w(LOG_TAG, stage, error)
        note(context, "$stage · ${error.javaClass.simpleName}")
    }

    @Volatile private var watchingCrashes = false

    // The alarm screen and service share one process, so a crash in either one
    // silences the turn without reaching any catch block. Keep that evidence.
    fun recordCrashes(context: Context) {
        if (watchingCrashes) return
        watchingCrashes = true
        val app = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                val cause = generateSequence(error) { it.cause }.last()
                val place = generateSequence(error) { it.cause }.flatMap { it.stackTrace.asSequence() }
                    .firstOrNull { it.className.startsWith("expo.modules.lifealarm.") }
                    ?.let { "${it.className.substringAfterLast('.')}.${it.methodName} · " }.orEmpty()
                // The process is about to die: write synchronously.
                prefs(app).edit().putLong("failureAt", System.currentTimeMillis())
                    .putString("failure", "Falha fatal · $place${cause.javaClass.simpleName}").commit()
            } catch (_: Throwable) {
            }
            previous?.uncaughtException(thread, error)
        }
    }

    fun read(context: Context): Map<String, Any> {
        val saved = prefs(context)
        return buildMap {
            for (key in listOf("armedFor", "lastArmedFor", "receivedAt", "serviceAt", "ringingAt", "audioAt", "vibrationAt", "screenAt", "activityCreatedAt", "screenRequestAt", "automaticScreenAt", "directRequestAt", "directScreenAt", "failureAt")) {
                saved.getLong(key, 0).takeIf { it > 0 }?.let { put(key, it.toDouble()) }
            }
            saved.getString("screenConditions", null)?.let { put("screenConditions", it) }
            saved.getString("failure", null)?.let { put("failure", it) }
        }
    }
}
