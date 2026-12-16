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
internal class ClosingPanel(private val activity: Activity, private val lengths: LongSnoozePanel, private val confirm: () -> Unit) : LinearLayout(activity) {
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
    private val list = LinearLayout(context).apply { orientation = VERTICAL }
    // Twenty alarms still fit: the list scrolls, fading at its edges, between the header and the OK.
    private val scroll = ScrollView(context).apply {
        visibility = View.GONE
        isVerticalScrollBarEnabled = false
        isVerticalFadingEdgeEnabled = true
        setFadingEdgeLength(context.dp(28))
        addView(list, FrameLayout.LayoutParams(-1, -2))
    }
    private val ok = context.pill("OK", RingColors.BACKDROP, RingColors.LIME, null) { confirm() }.apply {
        textSize = 22f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        visibility = View.GONE
    }

    /** The list leaves only with the OK: going back does nothing. */
    private val waitForOk by lazy { if (Build.VERSION.SDK_INT >= 33) OnBackInvokedCallback { } else null }
    val waitsForOk get() = ok.visibility == View.VISIBLE

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER
        setPadding(context.dp(32), 0, context.dp(32), 0)
        visibility = View.GONE
        isClickable = true
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE
        addView(ImageView(context).apply {
            setImageResource(context.applicationInfo.icon)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(context.dp(44), context.dp(44)).apply { bottomMargin = context.dp(18) })
        addView(headline, LayoutParams(-1, -2))
        addView(detail, LayoutParams(-1, -2))
        addView(postponeAll, LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = context.dp(16) })
        // With the list, the alarms take the middle of the screen and the OK stays in reach at the bottom.
        addView(scroll, LayoutParams(-1, 0, 1f).apply { topMargin = context.dp(20); bottomMargin = context.dp(20) })
        addView(ok, LayoutParams(-1, -2))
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
        setPadding(context.dp(20), context.dp(48), context.dp(20), context.dp(56))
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
        setPadding(context.dp(32), 0, context.dp(32), 0)
        animate().cancel()
        visibility = View.GONE
    }

    private fun rows() = runCatching { summaryRows(RingScreen.outcomes, AlarmQueue.returns(context)) }.getOrDefault(emptyList())

    /**
     * Draws the list again, with the times read now: the snoozed alarms by group, each one dragged as the alarm screen's
     * handle, and the dismissed ones folded at the end.
     */
    private fun fill() {
        val clock = DateFormat.getTimeFormat(context)
        val rows = rows()
        val returning = rows.filter { it.returnsAt != null }
        headline.text = when (val snoozed = rows.count { it.snoozed }) {
            0 -> "Nenhum em soneca"
            1 -> "1 despertador em soneca"
            else -> "$snoozed despertadores em soneca"
        }
        detail.text = if (returning.isEmpty()) "" else "← soneca   ·   → desativar   ·   ← e ↑ tempo"
        detail.visibility = if (returning.isEmpty()) View.GONE else View.VISIBLE
        postponeAll.visibility = if (returning.size > 1) View.VISIBLE else View.GONE
        list.removeAllViews()
        val groups = summaryGroups(rows)
        // Group headings only when the user named some group.
        val named = groups.any { it.first.isNotEmpty() }
        for ((index, entry) in groups.withIndex()) {
            val (group, members) = entry
            if (named) list.addView(groupHeading(group.ifEmpty { "Sem grupo" }, members),
                LayoutParams(-1, -2).apply { topMargin = context.dp(if (index == 0) 4 else 18); bottomMargin = context.dp(10) })
            for (row in members) list.addView(snoozedRow(row) { clock.format(Date(it)) },
                LayoutParams(-1, -2).apply { bottomMargin = context.dp(12) })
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
        }, LayoutParams(-1, -2).apply { topMargin = context.dp(6) })
        if (showDismissed) for (row in off) list.addView(rowCard(row.title, "Desativado", dim = true),
            LayoutParams(-1, -2).apply { bottomMargin = context.dp(10) })
    }

    private fun rowCard(name: String, outcome: String, dim: Boolean = false) = LinearLayout(context).apply {
        orientation = VERTICAL
        setPadding(context.dp(20), context.dp(16), context.dp(20), context.dp(16))
        background = GradientDrawable().apply {
            cornerRadius = context.dp(20).toFloat()
            setColor(if (dim) Color.rgb(26, 29, 32) else Color.rgb(38, 42, 46))
        }
        addView(TextView(context).apply {
            text = name
            textSize = if (dim) 18f else 22f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(if (dim) RingColors.MUTED else Color.WHITE)
        }, LayoutParams(-1, -2))
        addView(TextView(context).apply {
            text = outcome
            textSize = 16f
            setTextColor(RingColors.MUTED)
            setPadding(0, context.dp(4), 0, 0)
        }, LayoutParams(-1, -2))
    }

    private fun snoozedRow(row: SummaryRow, clock: (Long) -> String): View {
        val at = row.returnsAt ?: return rowCard(row.title, "Não volta a tocar", dim = true)
        return SwipeRow(context, rowCard(row.title, "Volta às ${clock(at)}")).apply {
            contentDescription = "${row.title}, volta às ${clock(at)}"
            onSnooze = { resnooze(setOf(row.source), null) }
            onDismiss = { dismiss(row, at) }
            onChooseLength = { lengths.show(row.title, plural = false) { minutes -> resnooze(setOf(row.source), minutes) } }
        }
    }

    /** A group's name and how many of its alarms snooze, with its own longer snooze. */
    private fun groupHeading(name: String, members: List<SummaryRow>) = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(4), 0, 0, 0)
        addView(TextView(context).apply {
            text = "${name.uppercase()}  ·  ${members.size}"
            textSize = 13f
            letterSpacing = 0.08f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(RingColors.MUTED)
        }, LayoutParams(0, -2, 1f))
        val sources = members.filter { it.returnsAt != null }.map { it.source }.toSet()
        if (sources.isNotEmpty()) addView(context.pill("Adiar", RingColors.LIME, Color.TRANSPARENT, RingColors.LIME) {
            lengths.show("Adiar $name", plural = sources.size > 1) { minutes -> resnooze(sources, minutes) }
        }.apply {
            textSize = 14f
            setPadding(context.dp(16), context.dp(8), context.dp(16), context.dp(8))
            contentDescription = "Adiar o grupo $name"
        }, LayoutParams(-2, -2))
    }

    private fun postponeEvery() {
        val sources = rows().filter { it.returnsAt != null }.map { it.source }.toSet()
        if (sources.isEmpty()) return
        lengths.show("Adiar todos em soneca", plural = sources.size > 1) { minutes -> resnooze(sources, minutes) }
    }

    /** [minutes]: a longer snooze; without it, each alarm's own snooze. Both count from now. */
    private fun resnooze(sources: Set<String>, minutes: Int?) {
        runCatching { AlarmQueue.resnooze(context, sources, minutes) }.onFailure { AlarmDiagnostics.failure(context, "Soneca pela lista", it) }
        fill()
    }

    private fun dismiss(row: SummaryRow, at: Long) {
        runCatching { AlarmQueue.dismiss(context, row.source, at) }.onFailure { AlarmDiagnostics.failure(context, "Desativar pela lista", it) }
        RingScreen.outcomes += TurnOutcome(row.source, row.title, false, System.currentTimeMillis(), row.group)
        fill()
    }
}
