package expo.modules.lifealarm

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.TextUtils
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/**
 * What the alarm screen shows when nothing else rings: a short message with what the user did to the last alarm, or the list
 * of the alarms that snoozed together, which waits for the OK. It covers the screen and takes the touches, so the slider
 * cannot act twice.
 */
@SuppressLint("ViewConstructor")
internal class ClosingPanel(private val activity: Activity, private val lengths: LongSnoozePanel, private val confirm: () -> Unit) : FrameLayout(activity) {
    private var showDismissed = false
    private var showUpcoming = false
    private val headline = TextView(context).apply {
        textSize = 26f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
    }
    private val detail = TextView(context).apply {
        textSize = 17f
        gravity = Gravity.CENTER
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(RingColors.MUTED)
        setPadding(0, context.dp(10), 0, 0)
    }
    private val postponeAll = context.pill("Adiar todos em soneca", RingColors.LIME, Color.TRANSPARENT, RingColors.LIME) { postponeEvery() }
        .apply { visibility = View.GONE }
    private val list = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        // One alarm at a time: there is a single handle.
        isMotionEventSplittingEnabled = false
    }
    // Twenty alarms still fit: the list scrolls, fading at its edges, between the header and the OK.
    private val scroll = ScrollView(context).apply {
        visibility = View.GONE
        isVerticalScrollBarEnabled = false
        isVerticalFadingEdgeEnabled = true
        setFadingEdgeLength(context.dp(28))
        addView(list, LayoutParams(-1, -2))
    }
    private val ok = context.pill("OK", RingColors.BACKDROP, RingColors.LIME, null) { confirm() }.apply {
        textSize = 22f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        visibility = View.GONE
    }

    private val handle = HandleLayer(context, scroll)
    private val column = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setPadding(context.dp(32), 0, context.dp(32), 0)
    }

    /** The list leaves only with the OK: going back does nothing. */
    private val waitForOk by lazy { if (Build.VERSION.SDK_INT >= 33) OnBackInvokedCallback { } else null }
    val waitsForOk get() = ok.visibility == View.VISIBLE

    init {
        visibility = View.GONE
        isClickable = true
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE
        column.addView(ImageView(context).apply {
            setImageResource(context.applicationInfo.icon)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(context.dp(44), context.dp(44)).apply { bottomMargin = context.dp(18) })
        column.addView(headline, LinearLayout.LayoutParams(-1, -2))
        column.addView(detail, LinearLayout.LayoutParams(-1, -2))
        column.addView(postponeAll, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = context.dp(16) })
        // With the list, the alarms take the middle of the screen and the OK stays in reach at the bottom.
        column.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = context.dp(20); bottomMargin = context.dp(20) })
        column.addView(ok, LinearLayout.LayoutParams(-1, -2))
        addView(column, LayoutParams(-1, -1))
        addView(handle, LayoutParams(-1, -1))
    }

    private fun appear() {
        alpha = 0f
        visibility = View.VISIBLE
        animate().alpha(1f).setDuration(350).start()
    }

    fun showMessage(message: Pair<String, String>) {
        headline.text = message.first
        detail.text = message.second
        appear()
    }

    /** Fades the message out, and then [done]. */
    fun leave(done: () -> Unit) = animate().alpha(0f).setDuration(300).withEndAction(done).start()

    /** The list of the alarms that snoozed together. It stays until the user's OK, so none goes unnoticed. */
    fun showSummary() {
        showDismissed = false
        showUpcoming = false
        fill()
        scroll.visibility = View.VISIBLE
        ok.visibility = View.VISIBLE
        column.setPadding(context.dp(20), context.dp(48), context.dp(20), context.dp(56))
        if (Build.VERSION.SDK_INT >= 33) waitForOk?.let {
            activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, it)
        }
        appear()
    }

    fun hide() {
        if (Build.VERSION.SDK_INT >= 33) waitForOk?.let(activity.onBackInvokedDispatcher::unregisterOnBackInvokedCallback)
        headline.visibility = View.VISIBLE
        detail.visibility = View.VISIBLE
        postponeAll.visibility = View.GONE
        scroll.visibility = View.GONE
        ok.visibility = View.GONE
        handle.clear()
        column.setPadding(context.dp(32), 0, context.dp(32), 0)
        animate().cancel()
        visibility = View.GONE
    }

    /** Draws an open list again: its alarms may have changed on their notifications. */
    fun refresh() { if (waitsForOk) fill() }

    private fun rows() = runCatching { summaryRows(RingScreen.outcomes, AlarmQueue.returns(context)) }.getOrDefault(emptyList())

    private fun moment(at: Long) = returnMoment(at, System.currentTimeMillis(), DateFormat.getTimeFormat(context))

    /**
     * Draws the list again, with the times read now: the snoozed alarms by the time they return, each one with the alarm
     * screen's handle when touched, and, folded at the end, the dismissed ones and the next rings, which take the same handle.
     */
    private fun fill() {
        val rows = rows()
        headline.text = when (val snoozed = rows.count { it.snoozed }) {
            0 -> "Nenhum em soneca"
            1 -> "1 despertador em soneca"
            else -> "$snoozed despertadores em soneca"
        }
        val groups = summaryGroups(rows)
        val returning = groups.count { it.first != null }
        val shown = rows.mapNotNull { row -> row.returnsAt?.let { row.source to it } }.toSet()
        val next = runCatching { AlarmQueue.upcoming(context, shown) }.getOrDefault(emptyList()).map(::RingingAlarm)
        val draggable = returning > 0 || showUpcoming && next.isNotEmpty()
        detail.text = if (draggable) "Toque em um deles e arraste" else ""
        detail.visibility = if (draggable) View.VISIBLE else View.GONE
        // With a single group, its own "Adiar" already is for all of them.
        postponeAll.visibility = if (returning > 1) View.VISIBLE else View.GONE
        list.removeAllViews()
        for ((index, entry) in groups.withIndex()) {
            val (at, members) = entry
            val several = members.size > 1
            val postpone = { postpone(members) }
            addHeading(if (at == null) "${if (several) "Não voltam" else "Não volta"} a tocar" else "${if (several) "Voltam" else "Volta"} ${moment(at)}",
                members.size, first = index == 0, postpone.takeIf { at != null })
            for (row in members) addRow(if (at == null) rowCard(row.title, dim = true) else snoozedRow(row, moment(at), members), 12)
        }
        val off = rows.filterNot { it.snoozed }
        if (off.isNotEmpty()) {
            fold("Desativados (${off.size})", showDismissed) { showDismissed = !showDismissed }
            if (showDismissed) for (row in off) addRow(if (row.outcome.undo == null) rowCard(row.title, dim = true) else undoCard(row), 10)
        }
        if (next.isEmpty()) return
        fold("Próximos (${next.size})", showUpcoming) { showUpcoming = !showUpcoming }
        if (showUpcoming) for ((at, members) in next.groupBy { it.at - it.at % 60_000L }) {
            addHeading("${if (members.size > 1) "Tocam" else "Toca"} ${moment(at)}", members.size, first = false) { choosePostpone(members) }
            for (alarm in members) addRow(upcomingRow(alarm, members), 12)
        }
    }

    private fun addRow(row: View, space: Int) = list.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = context.dp(space) })

    /** The title of a part of the list that opens and closes. */
    private fun fold(title: String, open: Boolean, toggle: () -> Unit) = list.addView(TextView(context).apply {
        text = "$title  ${if (open) "▴" else "▾"}"
        contentDescription = "$title, ${if (open) "aberto" else "fechado"}"
        textSize = 16f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        setTextColor(RingColors.MUTED)
        setPadding(0, context.dp(14), 0, context.dp(14))
        isClickable = true
        isFocusable = true
        setOnClickListener { toggle(); fill() }
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(6) })

    private fun rowCard(name: String, dim: Boolean = false) = TextView(context).apply {
        text = name
        textSize = if (dim) 18f else 22f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(if (dim) RingColors.MUTED else Color.WHITE)
        setPadding(context.dp(20), context.dp(if (dim) 16 else 22), context.dp(20), context.dp(if (dim) 16 else 22))
        background = cardBack(dim)
    }

    private fun cardBack(dim: Boolean) = GradientDrawable().apply {
        cornerRadius = context.dp(20).toFloat()
        setColor(if (dim) Color.rgb(26, 29, 32) else Color.rgb(38, 42, 46))
    }

    /** One turned off on this very list, which a wrong drag may have done. */
    private fun undoCard(row: SummaryRow) = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = cardBack(dim = true)
        setPadding(0, 0, context.dp(12), 0)
        addView(rowCard(row.title, dim = true).apply { background = null }, LinearLayout.LayoutParams(0, -2, 1f))
        addView(smallPill("Desfazer", "Desfazer: ${row.title} volta a tocar") { undo(row.outcome) }, LinearLayout.LayoutParams(-2, -2))
    }

    private fun smallPill(text: String, description: String, run: () -> Unit) = context.pill(text, RingColors.LIME, Color.TRANSPARENT, RingColors.LIME) { run() }.apply {
        textSize = 14f
        setPadding(context.dp(16), context.dp(8), context.dp(16), context.dp(8))
        contentDescription = description
    }

    /** [members]: the alarms that return with this one, which the handle also reaches with "Todos". */
    private fun snoozedRow(row: SummaryRow, moment: String, members: List<SummaryRow>) = HandleRow(context, rowCard(row.title), handle).apply {
        contentDescription = "${row.title}, volta $moment"
        together = members.size
        onSnooze = { resnooze(setOf(row.source), null) }
        onDismiss = { row.returnsAt?.let { dismiss(row, it) } }
        onChooseLength = { lengths.show(row.title, plural = false, listOfNotNull(row.returnsAt)) { minutes -> resnooze(setOf(row.source), minutes) } }
        onSnoozeAll = { resnooze(members.map { it.source }.toSet(), null) }
        onChooseAllLength = { postpone(members) }
    }

    /** One still to ring: later, it counts from its own time; off, only this ring goes. [members]: those that ring with it. */
    private fun upcomingRow(alarm: RingingAlarm, members: List<RingingAlarm>) = HandleRow(context, rowCard(alarm.title.ifBlank { "Despertador" }), handle).apply {
        contentDescription = "${alarm.title.ifBlank { "Despertador" }}, toca ${moment(alarm.at)}"
        together = members.size
        onSnooze = { postponeUpcoming(listOf(alarm), null) }
        onDismiss = { dismissUpcoming(alarm) }
        onChooseLength = { choosePostpone(listOf(alarm)) }
        onSnoozeAll = { postponeUpcoming(members, null) }
        onChooseAllLength = { choosePostpone(members) }
    }

    /** When these alarms ring, together, and how many they are, with their own longer snooze. */
    private fun addHeading(says: String, count: Int, first: Boolean, postpone: (() -> Unit)?) = list.addView(LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(4), 0, 0, 0)
        addView(TextView(context).apply {
            text = "$says  ·  $count"
            textSize = 17f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(if (postpone != null) RingColors.LIME else RingColors.MUTED)
        }, LinearLayout.LayoutParams(0, -2, 1f))
        if (postpone != null) addView(smallPill("Adiar", "Adiar ${if (count > 1) "os $count" else "o"} que ${says.replaceFirstChar(Char::lowercase)}", postpone), LinearLayout.LayoutParams(-2, -2))
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(if (first) 4 else 18); bottomMargin = context.dp(10) })

    private fun postpone(members: List<SummaryRow>) {
        val several = members.size > 1
        lengths.show(if (several) "Adiar os ${members.size} despertadores" else members.single().title, plural = several,
            members.mapNotNull { it.returnsAt }) { minutes ->
            resnooze(members.map { it.source }.toSet(), minutes)
        }
    }

    private fun choosePostpone(members: List<RingingAlarm>) {
        val several = members.size > 1
        lengths.show(if (several) "Adiar os ${members.size} despertadores" else members.single().title.ifBlank { "Despertador" }, plural = several,
            members.map { it.at }, verb = "Toca") { minutes -> postponeUpcoming(members, minutes) }
    }

    private fun postponeEvery() {
        val waiting = rows().filter { it.returnsAt != null }
        if (waiting.isEmpty()) return
        lengths.show("Adiar todos em soneca", plural = waiting.size > 1, waiting.mapNotNull { it.returnsAt }) { minutes ->
            resnooze(waiting.map { it.source }.toSet(), minutes)
        }
    }

    /** Does it and draws the list as it is then: what could not be done leaves everything as it was. */
    private fun act(what: String, job: () -> Boolean): Boolean =
        runCatching(job).onFailure { AlarmDiagnostics.failure(context, what, it) }.getOrDefault(false)

    /** [minutes]: a longer snooze; without it, their own one. Both add to the time each one already returns. */
    private fun resnooze(sources: Set<String>, minutes: Int?) {
        act("Soneca pela lista") { AlarmQueue.resnooze(context, sources, minutes) }
        fill()
    }

    private fun postponeUpcoming(alarms: List<RingingAlarm>, minutes: Int?) {
        act("Soneca de um próximo pela lista") { AlarmQueue.postpone(context, alarms.map { it.job.getString("source") to it.at }, minutes) }
        fill()
    }

    private fun dismiss(row: SummaryRow, at: Long) {
        // One that no longer returns at that time goes on: the list shows when it does.
        if (act("Desativar pela lista") { AlarmQueue.dismiss(context, row.source, at) })
            RingScreen.outcomes += TurnOutcome(row.source, row.title, false, System.currentTimeMillis(), undo = at)
        fill()
    }

    private fun dismissUpcoming(alarm: RingingAlarm) {
        val source = alarm.job.getString("source")
        // With the time, as two days of the same alarm may be there.
        if (act("Desativar um próximo pela lista") { AlarmQueue.dismissUpcoming(context, alarm.job) })
            RingScreen.outcomes += TurnOutcome(source, "${alarm.title.ifBlank { "Despertador" }} · ${moment(alarm.at).removePrefix("às ")}", false, System.currentTimeMillis(),
                undo = alarm.at, key = "$source@${alarm.at}")
        fill()
    }

    /** It rings again at the time it had: back among those in snooze or among the next ones. */
    private fun undo(outcome: TurnOutcome) {
        if (act("Desfazer pela lista") { AlarmQueue.undoDismissal(context, outcome.source, outcome.undo!!) }) {
            RingScreen.outcomes.removeAll { it.key == outcome.key }
            if (outcome.key == outcome.source) RingScreen.outcomes += TurnOutcome(outcome.source, outcome.title, true, System.currentTimeMillis())
        }
        fill()
    }
}
