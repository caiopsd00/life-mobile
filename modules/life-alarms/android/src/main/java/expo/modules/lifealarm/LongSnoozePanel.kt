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
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/** Where the choice starts, whatever was chosen for another alarm. */
private const val FIRST_CHOICE = 30

/**
 * A longer snooze, chosen in hours and minutes, and in days for an alarm that may wait that long, with − and +, over the alarm screen or the list of the queue. Nothing
 * happens until the confirmation; meanwhile the alarm keeps ringing.
 */
@SuppressLint("ViewConstructor")
internal class LongSnoozePanel(private val activity: Activity) : FrameLayout(activity) {
    private var minutes = FIRST_CHOICE
    private var longest = MAX_LONG_SNOOZE
    private var plural = false
    /** "Volta" or, for one still to ring, "Toca". */
    private var verb = "Volta"
    /** When the alarms of the list already return, which the length adds to; none for an alarm that rings. */
    private var returns = emptyList<Long>()
    /** What the longer snooze being chosen applies to: the ringing alarm, the whole queue or alarms of the list. */
    private var chosen: ((Int) -> Unit)? = null

    private val heading = TextView(context).apply {
        textSize = 20f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(Color.WHITE)
    }
    private val preview = TextView(context).apply {
        textSize = 17f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        setTextColor(RingColors.LIME)
        setPadding(0, context.dp(6), 0, 0)
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val confirm = context.pill("", RingColors.BACKDROP, RingColors.LIME, null) { chosen?.let { run -> hide(); run(minutes) } }.apply {
        textSize = 18f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
    }
    private val daysText = number()
    private val hoursText = number()
    private val minutesText = number()
    private val days = column(daysText, "dias", 24 * 60, "um dia")

    /** While the lengths show, going back closes only them; the alarm screen stays. */
    private val closeOnBack by lazy { if (Build.VERSION.SDK_INT >= 33) OnBackInvokedCallback { hide() } else null }

    val isOpen get() = visibility == View.VISIBLE

    init {
        val sheet = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            if (Build.VERSION.SDK_INT >= 28) accessibilityPaneTitle = "Tempo da soneca"
            setPadding(context.dp(22), context.dp(22), context.dp(22), context.dp(28))
            isClickable = true
            background = GradientDrawable().apply {
                setColor(Color.rgb(31, 34, 38))
                val radius = context.dp(28).toFloat()
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            }
            addView(heading, LinearLayout.LayoutParams(-1, -2))
            addView(preview, LinearLayout.LayoutParams(-1, -2))
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                addView(days, LinearLayout.LayoutParams(0, -2, 1f))
                addView(column(hoursText, "horas", 60, "uma hora"), LinearLayout.LayoutParams(0, -2, 1f))
                addView(column(minutesText, "minutos", 5, "cinco minutos"), LinearLayout.LayoutParams(0, -2, 1f))
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(18) })
            addView(confirm, LinearLayout.LayoutParams(-1, -2).apply { topMargin = context.dp(22) })
        }
        choose(minutes)
        visibility = View.GONE
        setBackgroundColor(Color.argb(140, 0, 0, 0))
        isClickable = true
        setOnClickListener { hide() }
        // The screen draws behind the navigation bar: keep the last button above it.
        setOnApplyWindowInsetsListener { _, insets ->
            @Suppress("DEPRECATION")
            val bar = if (Build.VERSION.SDK_INT >= 30) insets.getInsets(WindowInsets.Type.navigationBars()).bottom
                else insets.systemWindowInsetBottom
            sheet.setPadding(context.dp(22), context.dp(22), context.dp(22), context.dp(24) + bar)
            insets
        }
        addView(sheet, LayoutParams(-1, -2, Gravity.BOTTOM))
    }

    private fun number() = TextView(context).apply {
        textSize = 52f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        includeFontPadding = false
        setTextColor(Color.WHITE)
        setPadding(0, context.dp(10), 0, context.dp(2))
    }

    private fun step(symbol: String, description: String, delta: Int) = context.pill(symbol, RingColors.LIME, Color.rgb(51, 56, 61), null) {
        choose((minutes + delta).coerceIn(MIN_LONG_SNOOZE, longest))
    }.apply { textSize = 26f; contentDescription = description; setPadding(0, context.dp(8), 0, context.dp(8)) }

    private fun column(value: TextView, unit: String, delta: Int, description: String) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        addView(step("+", "Aumentar $description", delta), LinearLayout.LayoutParams(context.dp(72), -2))
        addView(value, LinearLayout.LayoutParams(-1, -2))
        addView(TextView(context).apply {
            text = unit
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(RingColors.MUTED)
            setPadding(0, 0, 0, context.dp(10))
        }, LinearLayout.LayoutParams(-1, -2))
        addView(step("−", "Diminuir $description", -delta), LinearLayout.LayoutParams(context.dp(72), -2))
    }

    private fun choose(length: Int) {
        minutes = length
        daysText.text = (length / 1440).toString()
        hoursText.text = (length / 60 % 24).toString()
        minutesText.text = (length % 60).toString().padStart(2, '0')
        val now = System.currentTimeMillis()
        val clock = DateFormat.getTimeFormat(context)
        val back = returns.ifEmpty { listOf(now) }.map { returnMoment(laterReturn(it, length, now), now, clock) }.distinct()
        preview.text = if (back.size > 1) "Cada um ${verb.lowercase()} ${snoozeLength(length)} mais tarde" else "$verb${if (plural) "m" else ""} ${back.single()}"
        confirm.text = if (returns.isEmpty()) "Soneca de ${snoozeLength(length)}" else "Adiar ${snoozeLength(length)}"
    }

    /** [title] says what the snooze applies to; [plural] when it is more than one alarm; [returns] when they already return, if they
     *  are in snooze; [longest] is how long it can be, in minutes; [apply] runs on confirming. */
    fun show(title: String, plural: Boolean, returns: List<Long> = emptyList(), longest: Int = MAX_LONG_SNOOZE, verb: String = "Volta", apply: (Int) -> Unit) {
        heading.text = title
        this.plural = plural
        this.verb = verb
        this.returns = returns
        chosen = apply
        this.longest = longest
        days.visibility = if (longest >= 24 * 60) View.VISIBLE else View.GONE
        choose(FIRST_CHOICE.coerceAtMost(longest))
        if (isOpen) return
        if (Build.VERSION.SDK_INT >= 33) closeOnBack?.let {
            activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, it)
        }
        alpha = 0f
        visibility = View.VISIBLE
        animate().alpha(1f).setDuration(180).start()
    }

    fun hide() {
        if (!isOpen) return
        visibility = View.GONE
        if (Build.VERSION.SDK_INT >= 33) closeOnBack?.let(activity.onBackInvokedDispatcher::unregisterOnBackInvokedCallback)
    }
}
