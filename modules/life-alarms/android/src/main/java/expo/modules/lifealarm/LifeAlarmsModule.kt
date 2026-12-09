package expo.modules.lifealarm

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Intent
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

class LifeAlarmsModule : Module() {
    private val context get() = requireNotNull(appContext.reactContext)
    private fun activity(): Activity = requireNotNull(appContext.currentActivity)

    override fun definition() = ModuleDefinition {
        Name("LifeAlarms")
        Function("status") { AlarmQueue.status(context) }
        AsyncFunction("replacePlan") { json: String, sources: String, pauses: String, generatedAt: Double, renewAt: Double ->
            AlarmQueue.replace(context, JSONArray(json), JSONObject(sources), JSONObject(pauses), generatedAt.toLong(), renewAt.toLong())
            AlarmQueue.status(context)
        }
        Function("completeRenewal") { request: String, success: Boolean ->
            AlarmRenewalService.complete(request, success)
        }
        AsyncFunction("listAlarmSounds") { ->
            val manager = RingtoneManager(context).apply { setType(RingtoneManager.TYPE_ALARM) }
            manager.cursor?.use { cursor ->
                buildList {
                    while (cursor.moveToNext()) {
                        val title = cursor.getString(RingtoneManager.TITLE_COLUMN_INDEX)
                        val uri = manager.getRingtoneUri(cursor.position)?.toString()
                        if (!title.isNullOrBlank() && uri != null) add(mapOf("title" to title, "uri" to uri))
                    }
                }.distinctBy { it["uri"] }
            } ?: emptyList()
        }
        Function("requestExact") {
            if (Build.VERSION.SDK_INT >= 31 && !context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()) {
                activity().startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}")))
            }
        }
        Function("requestNotifications") {
            val a = activity()
            a.runOnUiThread {
                if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    a.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 740)
                } else {
                    a.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, a.packageName))
                }
            }
        }
        Function("requestFullScreen") {
            if (Build.VERSION.SDK_INT >= 34 && !context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()) {
                activity().startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}")))
            }
        }
    }
}
