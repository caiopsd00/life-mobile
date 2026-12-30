package expo.modules.lifealarm
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

private fun key(o: JSONObject, vararg names: String) = names.joinToString(" ") { if (o.has(it)) o.get(it).toString().toBigDecimalOrNull()?.toPlainString() ?: o.get(it).toString() else "-" }
private fun ring(j: JSONObject) = JSONObject().put("source", j.getString("source")).put("at", j.getLong("at")).put("original", originalTime(j))
    .apply { if (j.has(POSTPONED)) put("postponedFrom", j.getLong(POSTPONED)); if (j.optBoolean(AGAIN)) put("again", true) }

/** Does again on `AlarmTurns` what a test did on its imitation (`tests/support/fakeAndroid.ts`), and tells where the two part ways. */
fun main(args: Array<String>) {
    var t = AlarmTurns(); var wrong = 0; var steps = 0; var skip = false; var seeds = 0
    for (line in File(args[0]).readLines()) {
        val o = JSONObject(line); val now = o.getLong("now"); val op = o.getString("op")
        if (op == "new") { t = AlarmTurns(); t.armed(true, now); skip = false; seeds++; continue }
        if (skip) continue
        steps++
        t = AlarmTurns(JSONObject(t.encode().toString()))
        val a = o.getJSONArray("args")
        // As Android does it: with every change, and when something in silence is due.
        t.followQuiet(now)
        val result: Any? = when (op) {
            "replacePlan" -> { t.replace(objects(JSONArray(a.getString(0))), JSONObject(a.getString(1)), JSONObject(a.getString(2)), a.getLong(3), a.getLong(4), JSONObject(a.getString(5))); null }
            "moveAlarm" -> t.move(a.getString(0), a.getLong(1), a.getLong(2), now)
            "ringAgain" -> t.ringAgain(JSONObject(a.getString(0)), a.getLong(1), now)
            "dismissAlarm" -> t.dismissWaiting(a.getString(0), a.getLong(1), now)
            "undoDismissal" -> t.undoDismissal(a.getString(0), a.getLong(1), now) != null
            "cancelSnooze" -> t.cancelSnooze(a.getString(0), now)
            "restoreDispensed" -> { t.restoreDispensed(a.getString(0), now); null }
            "dispenseAgain" -> t.dispenseAgain(a.getString(0), a.getLong(1), now)
            "setQuiet" -> t.setQuiet(Quiet.of(JSONObject(a.getString(0))), now)
            "endQuiet" -> { t.endQuiet(now); null }
            "ring" -> { t.collect(ALARM, now); while (true) { val j = t.selectAlarm(now) ?: break; t.finish(j, now, !a.isNull(0), if (a.isNull(0)) null else a.getInt(0)) }; null }
            else -> error(op)
        }
        t.followQuiet(now)
        val s = o.getJSONObject("state")
        fun lines(name: String, vararg n: String) = objects(s.getJSONArray(name)).map { key(it, *n) }.toSortedSet().toString()
        val pairs = listOf(
            Triple("held", lines("held", "source", "at", "original", "postponedFrom", "again"), t.held(now).map(::ring).map { key(it, "source", "at", "original", "postponedFrom", "again") }.toSortedSet().toString()),
            Triple("dispensed", lines("dispensed", "source", "at"), t.dispensed(now).map { key(it, "source", "at") }.toSortedSet().toString()),
            Triple("dismissals", lines("dismissals", "source", "original", "how"), t.dismissals().map { key(it, "source", "original", "how") }.toSortedSet().toString()),
            Triple("kept", lines("kept", "source", "at"), t.kept().map { key(it, "source", "at") }.toSortedSet().toString()),
            Triple("quiet", s.optString("until"), t.quiet?.until?.toString().orEmpty()),
            Triple("result", o.get("result").toString(), (result ?: JSONObject.NULL).toString()))
        val bad = pairs.filter { it.second != it.third }
        if (bad.isNotEmpty()) { wrong++; skip = true
            println("semente ${o.getInt("seed")} passo $steps $op ${if (op == "replacePlan") "" else a} agora $now")
            for ((n, f, k) in bad) println("  $n\n    imitação: $f\n    Kotlin:   $k") }
    }
    println("$seeds histórias, $steps passos conferidos, $wrong histórias com diferença")
    if (wrong > 0) kotlin.system.exitProcess(1)
}
