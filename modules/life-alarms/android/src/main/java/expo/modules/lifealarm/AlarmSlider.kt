package expo.modules.lifealarm

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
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
 * A pill with a handle in the middle: drag it left to snooze or right to dismiss.
 * Swiping takes a deliberate gesture, so a sleepy tap cannot silence the alarm.
 */
internal class AlarmSlider(context: Context) : View(context) {
    var onSnooze: (() -> Unit)? = null
    var onDismiss: (() -> Unit)? = null

    private val density = resources.displayMetrics.density
    private val scaled = resources.displayMetrics.scaledDensity
    private fun dp(value: Float) = value * density

    private val snoozeColor = Color.rgb(202, 226, 17)
    private val dismissColor = Color.rgb(242, 142, 130)
    private val trackColor = Color.rgb(36, 40, 45)
    private val borderColor = Color.rgb(54, 59, 66)
    private val knobIcon = Color.rgb(21, 23, 25)

    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = trackColor }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(1f)
        color = borderColor
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val knobPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val pulsePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = dp(2f) }
    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = dp(2.6f)
    }
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = 16f * scaled
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        textAlign = Paint.Align.CENTER
    }
    private val chevronPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = dp(2.2f)
    }
    private val track = RectF()
    private val fill = RectF()
    private val path = Path()

    private val knobRadius get() = height / 2f - dp(7f)
    private val travel get() = max(1f, width / 2f - knobRadius - dp(7f))

    /** Handle position from -1 (snooze) to 1 (dismiss). */
    private var position = 0f
    private var dragging = false
    private var downX = 0f
    private var startPosition = 0f
    private var armed = 0
    private var done = false
    private var settle: ValueAnimator? = null
    private var velocity: VelocityTracker? = null
    private var idle = 0f
    private val idleAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1_900
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            idle = it.animatedValue as Float
            if (!dragging && position == 0f) invalidate()
        }
    }
    private val snoozeAction = View.generateViewId()
    private val dismissAction = View.generateViewId()

    init {
        isFocusable = true
        isClickable = true
        contentDescription = "Controle do despertador. Deslize para a esquerda para soneca ou para a direita para desativar."
    }

    /** Ready for a new alarm turn. */
    fun reset() {
        settle?.cancel()
        done = false
        armed = 0
        position = 0f
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        idleAnimator.start()
    }

    override fun onDetachedFromWindow() {
        idleAnimator.cancel()
        settle?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        setMeasuredDimension(width, resolveSize(dp(92f).roundToInt(), heightMeasureSpec))
    }

    private fun blend(from: Int, to: Int, amount: Float): Int {
        val t = amount.coerceIn(0f, 1f)
        return Color.rgb(
            (Color.red(from) + (Color.red(to) - Color.red(from)) * t).roundToInt(),
            (Color.green(from) + (Color.green(to) - Color.green(from)) * t).roundToInt(),
            (Color.blue(from) + (Color.blue(to) - Color.blue(from)) * t).roundToInt(),
        )
    }

    private fun withAlpha(color: Int, alpha: Float) = Color.argb((alpha.coerceIn(0f, 1f) * 255).roundToInt(), Color.red(color), Color.green(color), Color.blue(color))

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat()
        val w = width.toFloat()
        val radius = h / 2f
        val cx = w / 2f + position * travel
        val cy = h / 2f
        val side = if (position < 0) snoozeColor else dismissColor
        val progress = abs(position)

        track.set(dp(1f), dp(1f), w - dp(1f), h - dp(1f))
        canvas.drawRoundRect(track, radius, radius, trackPaint)
        if (progress > 0f) {
            // Fill from the middle toward the chosen side, so the outcome is visible before release.
            fillPaint.color = withAlpha(side, 0.16f + 0.3f * progress)
            val left = if (position < 0) cx - knobRadius else w / 2f - knobRadius
            val right = if (position < 0) w / 2f + knobRadius else cx + knobRadius
            fill.set(left, dp(1f), right, h - dp(1f))
            canvas.drawRoundRect(fill, radius, radius, fillPaint)
        }
        canvas.drawRoundRect(track, radius, radius, borderPaint)

        // Side labels: the one being approached brightens, the other fades.
        val labelY = cy - (labelPaint.descent() + labelPaint.ascent()) / 2f
        val snoozeFocus = if (position < 0) progress else 0f
        val dismissFocus = if (position > 0) progress else 0f
        val sideCenter = dp(7f) + travel / 2f
        labelPaint.color = withAlpha(blend(Color.WHITE, snoozeColor, snoozeFocus), 0.82f - 0.6f * dismissFocus)
        canvas.drawText("Soneca", sideCenter, labelY, labelPaint)
        labelPaint.color = withAlpha(blend(Color.WHITE, dismissColor, dismissFocus), 0.82f - 0.6f * snoozeFocus)
        canvas.drawText("Desativar", w - sideCenter, labelY, labelPaint)

        if (!dragging && position == 0f) {
            // Chevrons drift outward to show the two directions.
            for (direction in listOf(-1f, 1f)) for (step in 0..1) {
                val phase = ((idle + step * 0.5f) % 1f)
                val x = w / 2f + direction * (knobRadius + dp(10f) + phase * dp(12f) + step * dp(2f))
                chevronPaint.color = withAlpha(Color.WHITE, 0.55f * (1f - phase))
                path.reset()
                path.moveTo(x - direction * dp(4f), cy - dp(7f))
                path.lineTo(x + direction * dp(3f), cy)
                path.lineTo(x - direction * dp(4f), cy + dp(7f))
                canvas.drawPath(path, chevronPaint)
            }
            // A soft pulse around the handle invites the drag.
            pulsePaint.color = withAlpha(snoozeColor, 0.45f * (1f - idle))
            canvas.drawCircle(cx, cy, knobRadius + dp(2f) + idle * dp(9f), pulsePaint)
        }

        knobPaint.color = when {
            position < 0 -> snoozeColor
            else -> blend(snoozeColor, dismissColor, progress)
        }
        canvas.drawCircle(cx, cy, knobRadius, knobPaint)
        iconPaint.color = knobIcon
        when {
            position < -0.35f -> drawSnooze(canvas, cx, cy)
            position > 0.35f -> drawStop(canvas, cx, cy)
            else -> drawClock(canvas, cx, cy)
        }
    }

    private fun drawClock(canvas: Canvas, cx: Float, cy: Float) {
        val r = dp(13f)
        canvas.drawCircle(cx, cy + dp(1.5f), r, iconPaint)
        canvas.drawLine(cx, cy + dp(1.5f), cx, cy - dp(6f), iconPaint)
        canvas.drawLine(cx, cy + dp(1.5f), cx + dp(5f), cy + dp(4.5f), iconPaint)
        canvas.drawLine(cx - dp(13f), cy - dp(11f), cx - dp(7f), cy - dp(16f), iconPaint)
        canvas.drawLine(cx + dp(13f), cy - dp(11f), cx + dp(7f), cy - dp(16f), iconPaint)
    }

    private fun drawSnooze(canvas: Canvas, cx: Float, cy: Float) {
        fun z(x: Float, y: Float, size: Float) {
            path.reset()
            path.moveTo(x - size, y - size)
            path.lineTo(x + size, y - size)
            path.lineTo(x - size, y + size)
            path.lineTo(x + size, y + size)
            canvas.drawPath(path, iconPaint)
        }
        z(cx - dp(4f), cy + dp(3f), dp(7f))
        z(cx + dp(8f), cy - dp(8f), dp(4.5f))
    }

    private fun drawStop(canvas: Canvas, cx: Float, cy: Float) {
        val s = dp(9f)
        canvas.drawLine(cx - s, cy - s, cx + s, cy + s, iconPaint)
        canvas.drawLine(cx + s, cy - s, cx - s, cy + s, iconPaint)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (done) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val cx = width / 2f + position * travel
                if (abs(event.x - cx) > knobRadius + dp(16f)) {
                    // A touch on the labels only nudges the handle as a hint.
                    nudge(if (event.x < width / 2f) -1f else 1f)
                    return true
                }
                settle?.cancel()
                parent?.requestDisallowInterceptTouchEvent(true)
                dragging = true
                downX = event.x
                startPosition = position
                velocity?.recycle()
                velocity = VelocityTracker.obtain().apply { addMovement(event) }
                return true
            }
            MotionEvent.ACTION_MOVE -> if (dragging) {
                velocity?.addMovement(event)
                position = (startPosition + (event.x - downX) / travel).coerceIn(-1f, 1f)
                val nowArmed = if (abs(position) >= THRESHOLD) sign(position).toInt() else 0
                if (nowArmed != armed) {
                    armed = nowArmed
                    if (armed != 0) performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                }
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (dragging) {
                dragging = false
                velocity?.addMovement(event)
                velocity?.computeCurrentVelocity(1000)
                val speed = (velocity?.xVelocity ?: 0f) / density
                velocity?.recycle()
                velocity = null
                val flung = event.actionMasked == MotionEvent.ACTION_UP && abs(position) >= 0.5f &&
                    abs(speed) > 900f && sign(speed) == sign(position)
                if (event.actionMasked == MotionEvent.ACTION_UP && (abs(position) >= THRESHOLD || flung)) complete(sign(position).toInt())
                else animateTo(0f, back = true)
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    private fun nudge(direction: Float) {
        if (dragging) return
        settle?.cancel()
        settle = ValueAnimator.ofFloat(0f, 0.18f * direction, 0f).apply {
            duration = 420
            interpolator = DecelerateInterpolator()
            addUpdateListener { position = it.animatedValue as Float; invalidate() }
            start()
        }
        announceForAccessibility("Deslize o botão do meio até ${if (direction < 0) "Soneca" else "Desativar"}.")
    }

    private fun animateTo(target: Float, back: Boolean, after: (() -> Unit)? = null) {
        settle?.cancel()
        settle = ValueAnimator.ofFloat(position, target).apply {
            duration = if (back) 320 else 140
            interpolator = if (back) OvershootInterpolator(1.6f) else DecelerateInterpolator()
            addUpdateListener { position = it.animatedValue as Float; invalidate() }
            if (after != null) addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) = after()
            })
            start()
        }
        if (back) armed = 0
    }

    private fun complete(direction: Int) {
        if (done || direction == 0) return
        done = true
        performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        animateTo(direction.toFloat(), back = false) {
            if (direction < 0) onSnooze?.invoke() else onDismiss?.invoke()
        }
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, "Soneca"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(dismissAction, "Desativar"))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        snoozeAction -> { complete(-1); true }
        dismissAction -> { complete(1); true }
        else -> super.performAccessibilityAction(action, arguments)
    }

    private companion object {
        const val THRESHOLD = 0.78f
    }
}
