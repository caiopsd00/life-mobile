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
import java.util.Date

/**
 * What the alarm screen shows when nothing else rings: a short message with what the user did to the last alarm, or the list
 * of the alarms that snoozed together, which waits for the OK. It covers the screen and takes the touches, so the slider
 * cannot act twice.
 */
@SuppressLint("ViewConstructor")
internal class ClosingPanel(private val activity: Activity, private val lengths: LongSnoozePanel, private val confirm: () -> Unit) : FrameLayout(activity) {
    private var showDismissed = false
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

    /**
     * Draws the list again, with the times read now: the snoozed alarms by the time they return, each one with the alarm
     * screen's handle when touched, and the dismissed ones folded at the end.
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
        detail.text = if (returning == 0) "" else "Toque em um deles e arraste"
        detail.visibility = if (returning == 0) View.GONE else View.VISIBLE
        // With a single group, its own "Adiar" already is for all of them.
        postponeAll.visibility = if (returning > 1) View.VISIBLE else View.GONE
        list.removeAllViews()
        for ((index, entry) in groups.withIndex()) {
            val (at, members) = entry
            val time = at?.let { DateFormat.getTimeFormat(context).format(Date(it)) }
            list.addView(groupHeading(time, members),
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(if (index == 0) 4 else 18); bottomMargin = context.dp(10) })
            for (row in members) list.addView(if (time == null) rowCard(row.title, dim = true) else snoozedRow(row, time, members),
                LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = context.dp(12) })
        }
        val off = rows.filterNot { it.snoozed }
        if (off.isEmpty()) return
        list.addView(TextView(context).apply {
            text = "Desativados (${off.size})  ${if (showDismissed) "▴" else "▾"}"
            textSize = 16f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setTextColor(RingColors.MUTED)
            setPadding(0, context.dp(14), 0, context.dp(14))
            isClickable = true
            isFocusable = true
            setOnClickListener { showDismissed = !showDismissed; fill() }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(6) })
        if (showDismissed) for (row in off) list.addView(rowCard(row.title, dim = true),
            LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = context.dp(10) })
    }

    private fun rowCard(name: String, dim: Boolean = false) = TextView(context).apply {
        text = name
        textSize = if (dim) 18f else 22f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(if (dim) RingColors.MUTED else Color.WHITE)
        setPadding(context.dp(20), context.dp(if (dim) 16 else 22), context.dp(20), context.dp(if (dim) 16 else 22))
        background = GradientDrawable().apply {
            cornerRadius = context.dp(20).toFloat()
            setColor(if (dim) Color.rgb(26, 29, 32) else Color.rgb(38, 42, 46))
        }
    }

    /** [members]: the alarms that return with this one, which the handle also reaches with "Todos". */
    private fun snoozedRow(row: SummaryRow, time: String, members: List<SummaryRow>) = HandleRow(context, rowCard(row.title), handle).apply {
        contentDescription = "${row.title}, volta às $time"
        together = members.size
        onSnooze = { resnooze(setOf(row.source), null) }
        onDismiss = { row.returnsAt?.let { dismiss(row, it) } }
        onChooseLength = { lengths.show(row.title, plural = false, listOfNotNull(row.returnsAt)) { minutes -> resnooze(setOf(row.source), minutes) } }
        onSnoozeAll = { resnooze(members.map { it.source }.toSet(), null) }
        onChooseAllLength = { postpone(time, members) }
    }

    /** When these alarms return, together, and how many they are, with their own longer snooze. */
    private fun groupHeading(time: String?, members: List<SummaryRow>) = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(4), 0, 0, 0)
        val several = members.size > 1
        addView(TextView(context).apply {
            text = when {
                time != null -> "${if (several) "Voltam" else "Volta"} às $time  ·  ${members.size}"
                else -> "${if (several) "Não voltam" else "Não volta"} a tocar  ·  ${members.size}"
            }
            textSize = 17f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(if (time != null) RingColors.LIME else RingColors.MUTED)
        }, LinearLayout.LayoutParams(0, -2, 1f))
        if (time != null) addView(context.pill("Adiar", RingColors.LIME, Color.TRANSPARENT, RingColors.LIME) { postpone(time, members) }.apply {
            textSize = 14f
            setPadding(context.dp(16), context.dp(8), context.dp(16), context.dp(8))
            contentDescription = if (several) "Adiar os ${members.size} que voltam às $time" else "Adiar o que volta às $time"
        }, LinearLayout.LayoutParams(-2, -2))
    }

    private fun postpone(time: String, members: List<SummaryRow>) {
        val several = members.size > 1
        lengths.show(if (several) "Adiar os ${members.size} das $time" else members.single().title, plural = several,
            members.mapNotNull { it.returnsAt }) { minutes ->
            resnooze(members.map { it.source }.toSet(), minutes)
        }
    }

    private fun postponeEvery() {
        val waiting = rows().filter { it.returnsAt != null }
        if (waiting.isEmpty()) return
        lengths.show("Adiar todos em soneca", plural = waiting.size > 1, waiting.mapNotNull { it.returnsAt }) { minutes ->
            resnooze(waiting.map { it.source }.toSet(), minutes)
        }
    }

    /** [minutes]: a longer snooze; without it, their own one. Both add to the time each one already returns. */
    private fun resnooze(sources: Set<String>, minutes: Int?) {
        runCatching { AlarmQueue.resnooze(context, sources, minutes) }.onFailure { AlarmDiagnostics.failure(context, "Soneca pela lista", it) }
        fill()
    }

    private fun dismiss(row: SummaryRow, at: Long) {
        val off = runCatching { AlarmQueue.dismiss(context, row.source, at) }
            .onFailure { AlarmDiagnostics.failure(context, "Desativar pela lista", it) }.getOrDefault(false)
        // One that no longer returns at that time goes on: the list shows when it does.
        if (off) RingScreen.outcomes += TurnOutcome(row.source, row.title, false, System.currentTimeMillis())
        fill()
    }
}
