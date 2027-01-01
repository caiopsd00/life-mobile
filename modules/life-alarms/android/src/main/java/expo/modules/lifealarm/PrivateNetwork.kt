package expo.modules.lifealarm

import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** A broadcast has little time: who does not answer is asked again on the next turn. */
private const val TIMEOUT = 8_000
/** The most one question takes: [TIMEOUT] starts again at each address and at each read. */
internal const val ANSWER_LIMIT = 15_000L

/** What a computer of the private network answers, or null without a whole good answer within [limit], from the search for its address to the last read. */
internal fun askPrivately(url: String, limit: Long = ANSWER_LIMIT, vararg headers: Pair<String, String>): String? =
    reach(url, limit, headers) { if (it.responseCode != 200) null else it.inputStream.bufferedReader().use { body -> body.readText() } }

/** Whether that computer took what it was told, or null without its word: closed, or in the middle of a restart. */
internal fun tellPrivately(url: String, body: String, limit: Long = ANSWER_LIMIT, vararg headers: Pair<String, String>): Boolean? = reach(url, limit, headers) {
    it.requestMethod = "POST"
    it.doOutput = true
    it.setRequestProperty("Content-Type", "application/json")
    it.outputStream.use { out -> out.write(body.toByteArray()) }
    it.responseCode.takeIf { code -> code < 500 }?.let { code -> code == 200 }
}

private fun <T> reach(url: String, limit: Long, headers: Array<out Pair<String, String>>, talk: (HttpURLConnection) -> T?): T? = runCatching {
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.connectTimeout = TIMEOUT
    // One who asks to wait longer waits for an answer held on purpose.
    connection.readTimeout = if (limit > ANSWER_LIMIT) limit.toInt() else TIMEOUT
    connection.instanceFollowRedirects = false
    for ((name, value) in headers) connection.setRequestProperty(name, value)
    val answer = FutureTask { talk(connection) }
    thread(name = "life-ask", isDaemon = true) { answer.run() }
    // Nothing interrupts the search for an address: past the limit its thread is left to end by itself.
    try { answer.get(limit, TimeUnit.MILLISECONDS) } finally { connection.disconnect() }
}.getOrNull()
