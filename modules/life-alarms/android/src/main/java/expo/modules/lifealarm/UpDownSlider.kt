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
import android.view.animation.OvershootInterpolator
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sign

/**
 * The control of the Air Domo alarms: an upright pill whose handle goes up to turn the alarm off and see what it is about,
 * or down to snooze. Upright on purpose, so the hand that swipes the usual alarms away without looking finds something else.
 * There is no longer snooze here.
 */
internal class UpDownSlider(context: Context) : View(context) {
    var onOpen: (() -> Unit)? = null
    var onSnooze: (() -> Unit)? = null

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
    private val travel get() = max(1f, height / 2f - radius)

    /** From -1, at the top, to 1, at the bottom. */
    private var position = 0f
    private var dragging = false
    private var downY = 0f
    private var armed = 0
    private var done = false
    private var settle: ValueAnimator? = null
    private var idle = 0f
    private val drift = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1_600
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { idle = it.animatedValue as Float; if (!dragging && position == 0f) invalidate() }
    }
    private val openAction = View.generateViewId()
    private val snoozeAction = View.generateViewId()

    init {
        isFocusable = true
        contentDescription = "Arraste para cima para desligar e ver, ou para baixo para soneca de 5 minutos. Os botões de volume não agem neste despertador."
    }

    fun reset() {
        settle?.cancel()
        done = false
        armed = 0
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
        val cy = height / 2f + position * travel
        val side = if (position > 0f) RingColors.LIME else RingColors.CORAL
        track.set(dp(1f), dp(1f), width - dp(1f), height - dp(1f))
        fill.color = Color.rgb(36, 40, 45)
        canvas.drawRoundRect(track, radius, radius, fill)
        if (position != 0f) {
            fill.color = shade(side, 0.16f + 0.3f * abs(position))
            track.set(dp(1f), min(cy, height / 2f) - knob, width - dp(1f), max(cy, height / 2f) + knob)
            canvas.drawRoundRect(track, radius, radius, fill)
        }
        track.set(dp(1f), dp(1f), width - dp(1f), height - dp(1f))
        canvas.drawRoundRect(track, radius, radius, border)
        words(canvas, listOf("Desligar", "e ver"), radius + dp(2f), RingColors.CORAL, max(0f, -position))
        words(canvas, listOf("Soneca", "5 min"), height - radius - dp(2f), RingColors.LIME, max(0f, position))
        if (!dragging && position == 0f) for (direction in listOf(-1f, 1f)) for (step in 0..1) {
            val phase = (idle + step * 0.5f) % 1f
            line.color = shade(Color.WHITE, 0.55f * (1f - phase))
            arrow(canvas, cx, cy + direction * (knob + dp(9f) + phase * dp(14f)), direction)
        }
        fill.color = if (position > 0f) RingColors.LIME else if (position < 0f) RingColors.CORAL else Color.WHITE
        canvas.drawCircle(cx, cy, knob, fill)
        line.color = Color.rgb(21, 23, 25)
        arrow(canvas, cx, cy - dp(9f), -1f)
        arrow(canvas, cx, cy + dp(9f), 1f)
    }

    private fun words(canvas: Canvas, lines: List<String>, center: Float, color: Int, focus: Float) {
        // The system's font size is followed up to where the pill still holds the word.
        label.textSize = 19f * resources.displayMetrics.scaledDensity
        val longest = lines.maxOf { label.measureText(it) }
        val room = width - dp(24f)
        if (longest > room) label.textSize *= room / longest
        label.color = if (focus > 0f) color else shade(Color.WHITE, 0.9f)
        val step = label.textSize * 1.15f
        val first = center - step * (lines.size - 1) / 2f - (label.descent() + label.ascent()) / 2f
        lines.forEachIndexed { index, text -> canvas.drawText(text, width / 2f, first + index * step, label) }
    }

    private fun arrow(canvas: Canvas, x: Float, y: Float, direction: Float) {
        path.reset()
        path.moveTo(x - dp(8f), y - direction * dp(3.5f))
        path.lineTo(x, y + direction * dp(3.5f))
        path.lineTo(x + dp(8f), y - direction * dp(3.5f))
        canvas.drawPath(path, line)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (done) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // Only the handle moves it: a palm on the pill does nothing.
                if (abs(event.y - height / 2f) > knob + dp(14f)) return true
                settle?.cancel()
                parent?.requestDisallowInterceptTouchEvent(true)
                dragging = true
                downY = event.y
            }
            MotionEvent.ACTION_MOVE -> if (dragging) {
                position = ((event.y - downY) / travel).coerceIn(-1f, 1f)
                val now = if (abs(position) >= THRESHOLD) sign(position).toInt() else 0
                if (now != armed) {
                    armed = now
                    if (armed != 0) performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                }
                invalidate()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (dragging) {
                dragging = false
                if (event.actionMasked == MotionEvent.ACTION_UP && armed != 0) complete(armed) else moveTo(0f, back = true)
            }
        }
        return true
    }

    private fun moveTo(target: Float, back: Boolean, after: (() -> Unit)? = null) {
        settle?.cancel()
        if (back) armed = 0
        settle = ValueAnimator.ofFloat(position, target).apply {
            duration = if (back) 300 else 140
            interpolator = if (back) OvershootInterpolator(1.4f) else DecelerateInterpolator()
            addUpdateListener { position = it.animatedValue as Float; invalidate() }
            if (after != null) addListener(object : AnimatorListenerAdapter() { override fun onAnimationEnd(animation: Animator) = after() })
            start()
        }
    }

    private fun complete(direction: Int) {
        if (done) return
        done = true
        performHapticFeedback(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        moveTo(direction.toFloat(), back = false) { if (direction < 0) onOpen?.invoke() else onSnooze?.invoke() }
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(openAction, "Desligar e ver"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, "Soneca de 5 minutos"))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        openAction -> { complete(-1); true }
        snoozeAction -> { complete(1); true }
        else -> super.performAccessibilityAction(action, arguments)
    }

    companion object {
        const val WIDTH = 116f
        const val HEIGHT = 340f
        private const val THRESHOLD = 0.8f
    }
}
