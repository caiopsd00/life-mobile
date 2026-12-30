package expo.modules.lifealarm

import org.json.JSONArray
import org.json.JSONObject

private fun names(array: JSONArray?) = (0 until (array?.length() ?: 0)).map { array!!.optString(it) }.filter(String::isNotEmpty).toSet()

/**
 * What "Não perturbe" keeps from ringing, as the user chose it: his standalone alarms, the ones of his agendas and the ones of the
 * panel, by kind ([domo]). [except]: the agendas that still ring. [until]: when it ends, or 0 until he turns it off.
 */
internal data class Quiet(val standalone: Boolean, val agendas: Boolean, val except: Set<String>, val domo: Set<String>, val until: Long) {
    val empty get() = !standalone && !agendas && domo.isEmpty()
    /** Every alarm there is. */
    val everything get() = standalone && agendas && except.isEmpty() && domo.size == domoKinds.size

    fun over(now: Long) = until != 0L && until <= now

    fun chooses(job: JSONObject) = when {
        domoAlarm(job) -> job.getString(DOMO) in domo
        job.has(AGENDA) -> agendas && job.getString(AGENDA) !in except
        else -> standalone
    }

    fun encode(): JSONObject = JSONObject().put("standalone", standalone).put("agendas", agendas).put("except", JSONArray(except))
        .put("domo", JSONArray(domo)).put("until", until)

    companion object {
        fun of(json: JSONObject) = Quiet(json.optBoolean("standalone"), json.optBoolean("agendas"), names(json.optJSONArray("except")),
            names(json.optJSONArray("domo")).intersect(domoKinds.toSet()), json.optLong("until"))
    }
}
