package expo.modules.lifealarm

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The control of the Air Domo alarms: an upright pill whose handle is pulled down to snooze, which also opens the panel on
 * what waits for the host. Upright on purpose, so the hand that swipes the usual alarms away without looking finds something
 * else. Nothing here turns the alarm off, nor snoozes it for longer: only solving the case on the panel ends it.
 */
internal class PullSlider(context: Context) : View(context) {
    var onPull: (() -> Unit)? = null

    private val density = resources.displayMetrics.density
    private fun dp(value: Float) = value * density
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = dp(1f); color = Color.rgb(54, 59, 66) }
    private val label = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = dp(2.6f)
    }
    private val track = RectF()
    private val path = Path()
    private val radius get() = width / 2f
    private val knob get() = radius - dp(8f)
    private val travel get() = max(1f, height - 2 * radius)

    /** From 0, at the top, to 1, at the bottom. */
    private var position = 0f
    private var dragging = false
    private var downY = 0f
    private var armed = false
    private var done = false
    private var settle: ValueAnimator? = null
    private var idle = 0f
    private val drift = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1_600
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { idle = it.animatedValue as Float; if (!dragging && position == 0f) invalidate() }
    }
    private val snoozeAction = View.generateViewId()

    init {
        isFocusable = true
        contentDescription = "Arraste para baixo para soneca de $DOMO_SNOOZE minutos e abrir o painel. Os botões de volume não agem neste despertador."
    }

    fun reset() {
        settle?.cancel()
        done = false
        armed = false
        position = 0f
        invalidate()
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); drift.start() }
    override fun onDetachedFromWindow() { drift.cancel(); settle?.cancel(); super.onDetachedFromWindow() }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(
        resolveSize(dp(WIDTH).roundToInt(), widthMeasureSpec), resolveSize(dp(HEIGHT).roundToInt(), heightMeasureSpec))

    private fun shade(color: Int, alpha: Float) = Color.argb((alpha.coerceIn(0f, 1f) * 255).roundToInt(), Color.red(color), Color.green(color), Color.blue(color))

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = radius + position * travel
        track.set(dp(1f), dp(1f), width - dp(1f), height - dp(1f))
        fill.color = Color.rgb(36, 40, 45)
        canvas.drawRoundRect(track, radius, radius, fill)
        if (position > 0f) {
            fill.color = shade(RingColors.LIME, 0.16f + 0.3f * position)
            track.set(dp(1f), dp(1f), width - dp(1f), cy + knob)
            canvas.drawRoundRect(track, radius, radius, fill)
        }
        track.set(dp(1f), dp(1f), width - dp(1f), height - dp(1f))
        canvas.drawRoundRect(track, radius, radius, border)
        val color = if (position > 0f) RingColors.LIME else shade(Color.WHITE, 0.9f)
        words(canvas, "Soneca", height - radius - dp(22f), 21f, color)
        words(canvas, "$DOMO_SNOOZE min", height - radius + dp(2f), 21f, color)
        words(canvas, "e abre o painel", height - radius + dp(26f), 13f, shade(color, 0.75f))
        if (!dragging && position == 0f) for (step in 0..1) {
            val phase = (idle + step * 0.5f) % 1f
            line.color = shade(Color.WHITE, 0.55f * (1f - phase))
            arrow(canvas, cx, cy + knob + dp(9f) + phase * dp(14f))
        }
        fill.color = if (position > 0f) RingColors.LIME else Color.WHITE
        canvas.drawCircle(cx, cy, knob, fill)
        line.color = Color.rgb(21, 23, 25)
        arrow(canvas, cx, cy)
    }

    private fun words(canvas: Canvas, text: String, center: Float, size: Float, color: Int) {
        // The system's font size is followed up to where the pill still holds the words.
        label.textSize = min(size * resources.displayMetrics.scaledDensity, dp(size * 1.3f))
        val room = width - dp(20f)
        val wide = label.measureText(text)
        if (wide > room) label.textSize *= room / wide
        label.color = color
        canvas.drawText(text, width / 2f, center - (label.descent() + label.ascent()) / 2f, label)
    }

    private fun arrow(canvas: Canvas, x: Float, y: Float) {
        path.reset()
        path.moveTo(x - dp(8f), y - dp(3.5f))
        path.lineTo(x, y + dp(3.5f))
        path.lineTo(x + dp(8f), y - dp(3.5f))
        canvas.drawPath(path, line)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (done) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // Only the handle moves it: a palm on the pill does nothing.
                if (abs(event.y - radius - position * travel) > knob + dp(14f)) return true
                settle?.cancel()
                parent?.requestDisallowInterceptTouchEvent(true)
                dragging = true
                downY = event.y
            }
            MotionEvent.ACTION_MOVE -> if (dragging) {
                position = ((event.y - downY) / travel).coerceIn(0f, 1f)
                val now = position >= THRESHOLD
                if (now != armed) {
                    armed = now
                    if (armed) performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                }
                invalidate()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (dragging) {
                dragging = false
                if (event.actionMasked == MotionEvent.ACTION_UP && armed) complete() else moveTo(0f, back = true)
            }
        }
        return true
    }

    private fun moveTo(target: Float, back: Boolean, after: (() -> Unit)? = null) {
        settle?.cancel()
        if (back) armed = false
        settle = ValueAnimator.ofFloat(position, target).apply {
            duration = if (back) 300 else 140
            interpolator = DecelerateInterpolator()
            addUpdateListener { position = it.animatedValue as Float; invalidate() }
            if (after != null) addListener(object : AnimatorListenerAdapter() { override fun onAnimationEnd(animation: Animator) = after() })
            start()
        }
    }

    private fun complete() {
        if (done) return
        done = true
        performHapticFeedback(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        // Taken now: when the handle arrives, this may already be the action of the next alarm.
        moveTo(1f, back = false, after = onPull)
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, "Soneca de $DOMO_SNOOZE minutos e abrir o painel"))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        snoozeAction -> { complete(); true }
        else -> super.performAccessibilityAction(action, arguments)
    }

    companion object {
        const val WIDTH = 116f
        const val HEIGHT = 300f
        private const val THRESHOLD = 0.75f
    }
}
