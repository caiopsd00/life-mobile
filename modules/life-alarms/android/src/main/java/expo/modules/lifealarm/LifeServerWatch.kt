package expo.modules.lifealarm

import android.content.Context
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/** What the Life's server says: its database, and up to which of its changes something is new for what rings or notifies. */
internal data class ServerMark(val line: String, val mark: Long)

/** Up to where the alarms here go with the server, as the app said after they last talked, and the [AlarmTurns.heldMark] it told there. */
internal data class ServerKnown(val address: String, val line: String, val cursor: Long, val held: String)

/**
 * Asks the Life's server, on the same turns as the Air Domo panel, if what was changed on the computer still has to come to the
 * alarms, and has the app renew them right then, also with its screens closed. One that fails leaves the server ahead, so the next
 * turn asks for it again.
 */
internal object LifeServerWatch {
    private const val PREFS = "life.server"
    private val asking = AtomicBoolean()

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** An empty address, with nothing here kept by the server, ends the questions. */
    fun follow(context: Context, known: ServerKnown) = prefs(context).edit().putString("address", known.address).putString("line", known.line)
        .putLong("cursor", known.cursor).putString("held", known.held).apply()

    private fun known(context: Context) = prefs(context).run {
        ServerKnown(getString("address", "").orEmpty(), getString("line", "").orEmpty(), getLong("cursor", 0L), getString("held", "").orEmpty())
    }

    fun parse(body: String): ServerMark? = runCatching { JSONObject(body).run { ServerMark(getString("line"), getLong("mark")) } }.getOrNull()

    fun ask(address: String, limit: Long = ANSWER_LIMIT) = askPrivately("${address}api/troca/marca", limit, "x-life" to "1")?.let(::parse)

    /** Whether the app has to talk to the server: it has something for the alarms, or does not know how they are now ([held]). */
    fun behind(known: ServerKnown, server: ServerMark, held: String) = server.line != known.line || server.mark > known.cursor || held != known.held

    fun check(context: Context) {
        // Before the first unlock the address does not open. A question under way does for both.
        if (!AlarmSystem.unlocked(context) || !asking.compareAndSet(false, true)) return
        try {
            val address = known(context).address
            if (address.isEmpty()) return
            // Out of reach, there is nobody to talk to.
            val server = ask(address) ?: return
            // The app may have talked to it meanwhile, or let go of it.
            val known = known(context)
            if (known.address == address && behind(known, server, AlarmQueue.heldMark(context))) AlarmRenewal.now(context)
        } finally { asking.set(false) }
    }
}
