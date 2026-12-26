package expo.modules.lifealarm

/** The renewals of the alarms, by their job in Android, which can start one with another under way: here each one has its turn. */
internal class RenewalTurns {
    /** The ones Android started and that did not end: the first is under way and the others wait for its end. */
    private val started = mutableListOf<Int>()
    private var again = false

    /** The renewal under way. */
    @get:Synchronized val current get() = started.firstOrNull()

    /** Scheduled again, one that Android started would be stopped. */
    @Synchronized fun runs(job: Int) = job in started

    /** The server has something. Tells whether to schedule its renewal: one that waits still takes it, and one under way may not. */
    @Synchronized fun asked(job: Int): Boolean {
        again = started.firstOrNull() == job
        return job !in started
    }

    /** What came with the server's renewal already under way may not have gone in it: whether it takes one more. */
    @Synchronized fun askedMeanwhile() = again.also { again = false }

    /** Android started one. Tells whether it is its turn already. */
    @Synchronized fun start(job: Int): Boolean {
        if (job in started) return false
        started += job
        return started.size == 1
    }

    /** One ended, or Android stopped it. Tells whether it was the one under way. */
    @Synchronized fun end(job: Int): Boolean {
        val current = started.firstOrNull() == job
        started -= job
        return current
    }
}
