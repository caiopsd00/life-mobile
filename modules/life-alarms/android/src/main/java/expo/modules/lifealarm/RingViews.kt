package expo.modules.lifealarm

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.widget.TextView
import kotlin.math.roundToInt

internal fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

/** The rounded button of the alarm screen. */
internal fun Context.pill(label: String, textColor: Int, fill: Int, stroke: Int?, action: () -> Unit) = TextView(this).apply {
    text = label
    textSize = 15f
    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    gravity = Gravity.CENTER
    setTextColor(textColor)
    setPadding(dp(20), dp(13), dp(20), dp(13))
    background = GradientDrawable().apply {
        cornerRadius = dp(22).toFloat()
        setColor(fill)
        stroke?.let { setStroke(dp(1), it) }
    }
    isClickable = true
    isFocusable = true
    setOnClickListener { action() }
}
