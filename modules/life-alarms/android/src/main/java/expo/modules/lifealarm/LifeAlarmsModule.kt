package expo.modules.lifealarm

import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

class LifeAlarmsModule : Module() {
    private val context get() = requireNotNull(appContext.reactContext)
    private fun activity(): Activity = checkNotNull(appContext.currentActivity) {
        "Abra a tela do Life para alterar as permissões."
    }

    private fun openSettings(action: String, withPackageUri: Boolean = true) {
        val activity = activity()
        val packageUri = Uri.parse("package:${activity.packageName}")
        val intent = if (withPackageUri) Intent(action, packageUri)
        else Intent(action).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        try {
            activity.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
        } catch (_: SecurityException) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
        }
    }

    private fun listAlarmSounds(): List<Map<String, String>> {
        val manager = RingtoneManager(context).apply { setType(RingtoneManager.TYPE_ALARM) }
        val titlesByUri = linkedMapOf<String, String>()
        manager.cursor?.use { cursor ->
            while (cursor.moveToNext()) {
                val title = cursor.getString(RingtoneManager.TITLE_COLUMN_INDEX)
                val uri = manager.getRingtoneUri(cursor.position)?.toString()
                if (!title.isNullOrBlank() && uri != null) titlesByUri.getOrPut(uri) { title }
            }
        }
        return titlesByUri.map { (uri, title) -> mapOf("title" to title, "uri" to uri) }
    }

    override fun definition() = ModuleDefinition {
        Name("LifeAlarms")
        // The first opening after an update or reinstall brings back the notifications Android dropped, if the update
        // broadcast did not already; afterwards, opening the app does nothing.
        OnCreate {
            val app = appContext.reactContext?.applicationContext ?: return@OnCreate
            Thread { runCatching { AlarmQueue.restoreNoticesOnce(app) }.onFailure { Log.w(LOG_TAG, "Avisos não restaurados.", it) } }.start()
        }
        Function("takeOpenedAlarm") { OpenedAlarm.take(context) }
        Function("status") { AlarmSystem.status(context) }
        AsyncFunction("watchAirDomo") { address: String -> AirDomoWatch.update(context, address) }
        Function("checkAirDomo") { AirDomoWatch.checkNow(context) }
        AsyncFunction("followServer") { address: String, line: String, cursor: Double, held: String ->
            LifeServerWatch.follow(context, ServerKnown(address, line, cursor.toLong(), held))
        }
        Function("heldMark") { AlarmQueue.heldMark(context) }
        Function("diagnostics") { AlarmDiagnostics.read(context) }
        Function("snoozes") { AlarmQueue.snoozes(context) }
        Function("panelAlarms") { AirDomoWatch.ahead(context) }
        Function("heldRings") { AlarmQueue.held(context) }
        Function("dispensed") { AlarmQueue.dispensed(context) }
        Function("dismissals") { AlarmQueue.dismissals(context) }
        Function("quickAlarms") { AlarmQueue.quickRequests(context) }
        AsyncFunction("acknowledgeQuickAlarms") { keys: List<String> -> AlarmQueue.acknowledgeQuickAlarms(context, keys) }
        AsyncFunction("eventNotices") { ->
            EventReminders.shown(context).map { mapOf("tag" to it.tag, "source" to it.source, "start" to it.start.toDouble()) }
        }
        AsyncFunction("restoreEventNotices") { -> EventReminders.restore(context) }
        AsyncFunction("restoreEventNoticesOnce") { -> AlarmQueue.restoreEventsOnce(context) }
        AsyncFunction("updateEventNotices") { events: String -> EventReminders.update(context, objects(JSONArray(events))) }
        AsyncFunction("removeEventNotices") { tags: List<String> -> EventReminders.remove(context, tags) }
        AsyncFunction("restoreDispensed") { source: String -> AlarmQueue.restoreDispensed(context, source) }
        AsyncFunction("dispenseAgain") { source: String, at: Double -> AlarmQueue.dispenseAgain(context, source, at.toLong()) }
        AsyncFunction("moveAlarm") { source: String, at: Double, to: Double -> AlarmQueue.move(context, source, at.toLong(), to.toLong()) }
        AsyncFunction("ringAgain") { job: String, at: Double -> AlarmQueue.ringAgain(context, JSONObject(job), at.toLong()) }
        Function("quiet") { AlarmQueue.quiet(context) }
        AsyncFunction("setQuiet") { quiet: String -> AlarmQueue.setQuiet(context, Quiet.of(JSONObject(quiet))) }
        AsyncFunction("endQuiet") { -> AlarmQueue.endQuiet(context) }
        Function("reactivated") { AlarmQueue.reactivated(context) }
        AsyncFunction("dismissAlarm") { source: String, at: Double -> AlarmQueue.dismiss(context, source, at.toLong()) }
        AsyncFunction("undoDismissal") { source: String, at: Double -> AlarmQueue.undoDismissal(context, source, at.toLong()) }
        AsyncFunction("cancelSnooze") { source: String -> AlarmQueue.cancelSnooze(context, source) }
        AsyncFunction("replacePlan") { json: String, sources: String, pauses: String, generatedAt: Double, renewAt: Double, held: String ->
            AlarmQueue.replace(context, JSONArray(json), JSONObject(sources), JSONObject(pauses), generatedAt.toLong(), renewAt.toLong(), JSONObject(held))
            AlarmSystem.status(context)
        }
        Function("completeRenewal") { request: String, success: Boolean ->
            AlarmRenewalService.complete(request, success)
        }
        AsyncFunction("listAlarmSounds") { -> listAlarmSounds() }
        AsyncFunction("playAlarmSound") { uri: String? -> TonePreview.play(context, uri?.let(Uri::parse)) }
        AsyncFunction("stopAlarmSound") { -> TonePreview.stop() }
        AsyncFunction("requestExact") { ->
            if (Build.VERSION.SDK_INT >= 31 && !context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()) {
                openSettings(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                true
            } else false
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("requestNotifications") { ->
            openSettings(Settings.ACTION_APP_NOTIFICATION_SETTINGS, withPackageUri = false)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("openChannelSettings") { mode: String ->
            if (Build.VERSION.SDK_INT >= 26) {
                val activity = activity()
                try {
                    activity.startActivity(Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
                        .putExtra(Settings.EXTRA_CHANNEL_ID, AlarmSystem.channel(context, mode)))
                } catch (_: ActivityNotFoundException) {
                    openSettings(Settings.ACTION_APP_NOTIFICATION_SETTINGS, withPackageUri = false)
                }
            }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("requestFullScreen") { ->
            if (Build.VERSION.SDK_INT >= 34 && !context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()) {
                openSettings(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
                true
            } else false
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("requestOverlay") { ->
            if (!AlarmSystem.canOpenOverApps(context)) {
                openSettings(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
                true
            } else false
        }.runOnQueue(Queues.MAIN)
    }
}
