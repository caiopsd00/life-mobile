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
 * Holding the handle at the snooze end opens the two ways of an L: left and then up chooses the length of the snooze;
 * with several alarms in the queue, left and then down snoozes all of them. From there a third way goes right, closing a C:
 * it chooses a longer snooze for all of them. The ways are drawn outside the view's own bounds, so its parents must not
 * clip their children and must leave [WAY] free below it.
 * [grabAnywhere]: the handle follows a touch that began at any point, over the list of the alarms that snoozed together.
 */
internal class AlarmSlider(context: Context, private val grabAnywhere: Boolean = false) : View(context) {
    var onSnooze: (() -> Unit)? = null
    var onDismiss: (() -> Unit)? = null
    var onSnoozeAll: (() -> Unit)? = null
    var onChooseLength: (() -> Unit)? = null
    var onChooseAllLength: (() -> Unit)? = null
    /** The handle came back to the middle: the touch ended without an action, or with one that asks for the length. */
    var onRest: (() -> Unit)? = null
    /** How many alarms are in the queue, read when the handle reaches the snooze end. */
    var queued: () -> Int = { 1 }

    private val density = resources.displayMetrics.density
    private val scaled = resources.displayMetrics.scaledDensity
    private fun dp(value: Float) = value * density

    private val snoozeColor = RingColors.LIME
    private val dismissColor = RingColors.CORAL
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
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val wayPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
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
    /** Free width for a label, between the rounded end of the pill and the arrows beside the handle. */
    private val labelSpace get() = width / 2f - knobRadius - dp(28f) - dp(LABEL_MARGIN)
    private val travel get() = max(1f, width / 2f - knobRadius - dp(7f))

    /** Handle position from -1 (snooze) to 1 (dismiss). */
    private var position = 0f
    private var dragging = false
    private var downX = 0f
    /** How far the finger goes to take the handle to each end. */
    private var leftReach = 1f
    private var rightReach = 1f
    private var startPosition = 0f
    private var armed = 0
    /** An action was chosen: the handle takes no more touches until [reset]. */
    var done = false
        private set
    /** Alarms in the queue when the ways opened, the down one only for several; 0 while they are closed. */
    private var count = 0
    /** How far the ways have opened, from 0 to 1, and where the handle is on them: from -1 (all) to 1 (length). */
    private var open = 0f
    private var lift = 0f
    private var liftArmed = false
    private var turnY = 0f
    /** The way right from "all": how far it opened and where the handle is on it, both from 0 to 1. */
    private var sideOpen = 0f
    private var side = 0f
    private var sideArmed = false
    private var turnX = 0f
    private var sideOpening: ValueAnimator? = null
    private var opening: ValueAnimator? = null
    private val climb get() = dp(WAY)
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
    private val snoozeAllAction = View.generateViewId()
    private val lengthAction = View.generateViewId()
    private val allLengthAction = View.generateViewId()
    private val dismissAction = View.generateViewId()

    init {
        isFocusable = true
        isClickable = true
    }

    /** Ready for a new alarm turn. */
    fun reset() {
        settle?.cancel()
        done = false
        armed = 0
        position = 0f
        closeWays()
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        idleAnimator.start()
    }

    override fun onDetachedFromWindow() {
        idleAnimator.cancel()
        settle?.cancel()
        opening?.cancel()
        sideOpening?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        setMeasuredDimension(width, resolveSize(dp(92f).roundToInt(), heightMeasureSpec))
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        // Both labels shrink together on narrow screens or with a large system font, so they never touch the arrows.
        labelPaint.textSize = 22f * scaled
        val longest = labelPaint.measureText(DISMISS_LABEL)
        if (longest > labelSpace) labelPaint.textSize *= max(0f, labelSpace) / longest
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
        val cx = w / 2f + position * travel + side * climb
        val middle = h / 2f
        val cy = middle - lift * climb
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
        val labelY = middle - (labelPaint.descent() + labelPaint.ascent()) / 2f
        val snoozeFocus = if (position < 0) progress else 0f
        val dismissFocus = if (position > 0) progress else 0f
        val sideCenter = dp(LABEL_MARGIN) + labelSpace / 2f
        labelPaint.color = withAlpha(blend(Color.WHITE, snoozeColor, snoozeFocus), (0.82f - 0.6f * dismissFocus) * (1f - open))
        canvas.drawText(SNOOZE_LABEL, sideCenter, labelY, labelPaint)
        labelPaint.color = withAlpha(blend(Color.WHITE, dismissColor, dismissFocus), 0.82f - 0.6f * snoozeFocus)
        canvas.drawText(DISMISS_LABEL, w - sideCenter, labelY, labelPaint)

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

        if (open > 0f) drawWays(canvas, radius, h)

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

    /** The ways from the snooze end: an upright pill with a label at each end and arrows that point to them. */
    private fun drawWays(canvas: Canvas, radius: Float, h: Float) {
        // The way right lies under the upright pill, which covers where they meet.
        if (count > 1 && sideOpen > 0f) drawSide(canvas, radius, h)
        val top = dp(1f) - climb * open
        val bottom = h - dp(1f) + if (count > 1) climb * open else 0f
        fill.set(dp(1f), top, 2 * radius - dp(1f), bottom)
        canvas.drawRoundRect(fill, radius, radius, trackPaint)
        fillPaint.color = withAlpha(snoozeColor, 0.14f + 0.32f * abs(lift))
        canvas.drawRoundRect(fill, radius, radius, fillPaint)
        borderPaint.color = snoozeColor
        canvas.drawRoundRect(fill, radius, radius, borderPaint)
        borderPaint.color = borderColor
        // The handle covers the label as it arrives.
        val visible = open * (1f - abs(lift))
        wayPaint.color = withAlpha(snoozeColor, visible)
        wayPaint.textSize = 22f * scaled
        val room = 2 * radius - dp(20f)
        val length = max(wayPaint.measureText(LENGTH_LABEL), wayPaint.measureText(ALL_LABEL))
        if (length > room) wayPaint.textSize *= room / length
        val line = wayPaint.textSize
        chevronPaint.color = withAlpha(snoozeColor, visible)
        canvas.drawText(LENGTH_LABEL, radius, top + dp(20f) + line, wayPaint)
        drawArrow(canvas, radius, h / 2f - knobRadius - dp(12f), up = true)
        if (count < 2) return
        canvas.drawText(ALL_LABEL, radius, bottom - dp(24f) - line, wayPaint)
        canvas.drawText(count.toString(), radius, bottom - dp(22f), wayPaint)
        drawArrow(canvas, radius, h / 2f + knobRadius + dp(12f), up = false)
    }

    /** The way right from "all", at the bottom of the upright pill, with its label at the far end. */
    private fun drawSide(canvas: Canvas, radius: Float, h: Float) {
        val center = h / 2f + climb
        val right = 2 * radius - dp(1f) + climb * sideOpen
        fill.set(dp(1f), center - radius + dp(1f), right, center + radius - dp(1f))
        canvas.drawRoundRect(fill, radius, radius, trackPaint)
        fillPaint.color = withAlpha(snoozeColor, 0.14f + 0.32f * side)
        canvas.drawRoundRect(fill, radius, radius, fillPaint)
        borderPaint.color = snoozeColor
        canvas.drawRoundRect(fill, radius, radius, borderPaint)
        borderPaint.color = borderColor
        val visible = sideOpen * (1f - side)
        wayPaint.color = withAlpha(snoozeColor, visible)
        wayPaint.textSize = 22f * scaled
        val room = 2 * radius - dp(12f)
        if (wayPaint.measureText(LENGTH_LABEL) > room) wayPaint.textSize *= room / wayPaint.measureText(LENGTH_LABEL)
        canvas.drawText(LENGTH_LABEL, right - radius, center - (wayPaint.descent() + wayPaint.ascent()) / 2f, wayPaint)
        chevronPaint.color = withAlpha(snoozeColor, visible)
        val x = radius + knobRadius + dp(12f)
        path.reset()
        path.moveTo(x - dp(2f), center - dp(7f))
        path.lineTo(x + dp(5f), center)
        path.lineTo(x - dp(2f), center + dp(7f))
        canvas.drawPath(path, chevronPaint)
    }

    private fun openSide(x: Float) {
        if (sideOpening != null || sideOpen > 0f) return
        turnX = x
        sideOpening = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 180
            interpolator = DecelerateInterpolator()
            addUpdateListener { sideOpen = it.animatedValue as Float; invalidate() }
            start()
        }
        announceForAccessibility("Arraste para a direita para escolher o tempo da soneca de todos.")
    }

    private fun closeSide() {
        sideOpening?.cancel()
        sideOpening = null
        sideOpen = 0f
        side = 0f
        sideArmed = false
    }

    private fun drawArrow(canvas: Canvas, x: Float, y: Float, up: Boolean) {
        val side = if (up) 1f else -1f
        path.reset()
        path.moveTo(x - dp(7f), y + side * dp(2f))
        path.lineTo(x, y - side * dp(5f))
        path.lineTo(x + dp(7f), y + side * dp(2f))
        canvas.drawPath(path, chevronPaint)
    }

    private fun openWays(y: Float) {
        if (count > 0) return
        count = max(1, queued())
        turnY = y
        opening?.cancel()
        opening = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 180
            interpolator = DecelerateInterpolator()
            addUpdateListener { open = it.animatedValue as Float; invalidate() }
            start()
        }
        announceForAccessibility("Arraste para cima para escolher o tempo da soneca" +
            if (count > 1) " ou para baixo para pôr os $count despertadores em soneca." else ".")
    }

    private fun closeWays() {
        opening?.cancel()
        count = 0
        open = 0f
        lift = 0f
        liftArmed = false
        closeSide()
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
                if (!grabAnywhere && abs(event.x - cx) > knobRadius + dp(16f)) {
                    // A touch on the labels only nudges the handle as a hint.
                    nudge(if (event.x < width / 2f) -1f else 1f)
                    return true
                }
                settle?.cancel()
                parent?.requestDisallowInterceptTouchEvent(true)
                dragging = true
                downX = event.x
                // A touch that began near a side of the screen still reaches that end.
                leftReach = if (grabAnywhere) reach(event.rawX) else travel
                rightReach = if (grabAnywhere) reach(resources.displayMetrics.widthPixels - event.rawX) else travel
                startPosition = position
                velocity?.recycle()
                velocity = VelocityTracker.obtain().apply { addMovement(event) }
                return true
            }
            MotionEvent.ACTION_MOVE -> if (dragging) {
                velocity?.addMovement(event)
                val moved = event.x - downX
                val reached = (startPosition + moved / (if (moved < 0) leftReach else rightReach)).coerceIn(-1f, 1f)
                if (count > 0) {
                    // Without a way down, going down first does not count against the climb.
                    if (count < 2) turnY = max(turnY, event.y)
                    val climbed = turnY - event.y
                    lift = (sign(climbed) * max(0f, abs(climbed) - dp(10f)) / climb).coerceIn(-1f, 1f)
                    // At "all", going right chooses the length for all of them; meanwhile the handle stays down.
                    if (count > 1 && (lift <= -THRESHOLD || side > 0f)) {
                        openSide(event.x)
                        side = ((event.x - turnX - dp(10f)) / climb).coerceIn(0f, 1f)
                        if (side > 0f) lift = -1f
                        val nowSide = side >= THRESHOLD
                        if (nowSide != sideArmed) {
                            sideArmed = nowSide
                            if (sideArmed) performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                        }
                    } else if (sideOpen > 0f || sideOpening != null) closeSide()
                    val nowLifted = abs(lift) >= THRESHOLD
                    if (nowLifted != liftArmed) {
                        liftArmed = nowLifted
                        if (liftArmed) performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    }
                }
                // A thumb going up or down also drifts sideways: meanwhile the handle stays on its way.
                position = if (lift != 0f) min(reached, -1f + max(0f, 0.2f - abs(lift))) else reached
                val nowArmed = if (abs(position) >= THRESHOLD) sign(position).toInt() else 0
                if (nowArmed != armed) {
                    armed = nowArmed
                    if (armed != 0) performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                    if (armed < 0) openWays(event.y) else closeWays()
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
                if (event.actionMasked == MotionEvent.ACTION_UP && sideArmed) chooseAllLength()
                else if (event.actionMasked == MotionEvent.ACTION_UP && liftArmed && side == 0f) { if (lift > 0f) chooseLength() else completeAll() }
                // Halfway right is also a change of mind.
                else if (side > 0f) goBack()
                // Letting go halfway is a change of mind: nothing happens and the alarm keeps ringing.
                else if (abs(lift) > 0.25f) goBack()
                else if (event.actionMasked == MotionEvent.ACTION_UP && (abs(position) >= THRESHOLD || flung)) complete(sign(position).toInt())
                else goBack()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    /** The handle arms a little before the finger runs out of [room], the space up to the side of the screen. */
    private fun reach(room: Float) = min(travel, max(dp(20f), room - dp(8f)) / THRESHOLD)

    private fun nudge(direction: Float) {
        if (dragging) return
        settle?.cancel()
        settle = ValueAnimator.ofFloat(0f, 0.18f * direction, 0f).apply {
            duration = 420
            interpolator = DecelerateInterpolator()
            addUpdateListener { position = it.animatedValue as Float; invalidate() }
            start()
        }
        announceForAccessibility("Deslize o botão do meio até ${if (direction < 0) SNOOZE_LABEL else DISMISS_LABEL}.")
    }

    private fun goBack() = animateTo(0f, back = true, after = onRest)

    private fun animateTo(target: Float, back: Boolean, after: (() -> Unit)? = null) {
        settle?.cancel()
        opening?.cancel()
        val fromLift = lift
        val fromOpen = open
        val fromSide = side
        val fromSideOpen = sideOpen
        sideOpening?.cancel()
        sideOpening = null
        settle = ValueAnimator.ofFloat(position, target).apply {
            duration = if (back) 320 else 140
            interpolator = if (back) OvershootInterpolator(1.6f) else DecelerateInterpolator()
            addUpdateListener {
                position = it.animatedValue as Float
                // The ways close along with the handle.
                lift = fromLift * (1f - it.animatedFraction).coerceIn(0f, 1f)
                open = fromOpen * (1f - it.animatedFraction).coerceIn(0f, 1f)
                side = fromSide * (1f - it.animatedFraction).coerceIn(0f, 1f)
                sideOpen = fromSideOpen * (1f - it.animatedFraction).coerceIn(0f, 1f)
                invalidate()
            }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) = closeWays()
            })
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
        // Taken now: when the handle arrives, these may already be the actions of the next alarm.
        animateTo(direction.toFloat(), back = false, after = if (direction < 0) onSnooze else onDismiss)
    }

    /** The alarm keeps ringing while the user chooses, so the handle goes back to the middle. */
    private fun chooseLength() {
        performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        goBack()
        onChooseLength?.invoke()
    }

    /** The alarms keep ringing while the user chooses the length for all of them. */
    private fun chooseAllLength() {
        performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        goBack()
        onChooseAllLength?.invoke()
    }

    private fun completeAll() {
        if (done) return
        done = true
        performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        position = -1f
        val action = onSnoozeAll
        settle?.cancel()
        settle = ValueAnimator.ofFloat(lift, -1f).apply {
            duration = 140
            interpolator = DecelerateInterpolator()
            addUpdateListener { lift = it.animatedValue as Float; invalidate() }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) { action?.invoke() }
            })
            start()
        }
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, SNOOZE_LABEL))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(dismissAction, DISMISS_LABEL))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(lengthAction, "Escolher o tempo da soneca"))
        if (queued() > 1) {
            info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAllAction, "Soneca em todos"))
            info.addAction(AccessibilityNodeInfo.AccessibilityAction(allLengthAction, "Escolher o tempo da soneca de todos"))
        }
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        snoozeAction -> { complete(-1); true }
        dismissAction -> { complete(1); true }
        snoozeAllAction -> { completeAll(); true }
        lengthAction -> { if (!done) chooseLength(); true }
        allLengthAction -> { if (!done) chooseAllLength(); true }
        else -> super.performAccessibilityAction(action, arguments)
    }

    companion object {
        /** Length of each way of the L, in dp. */
        const val WAY = 128f
        private const val THRESHOLD = 0.78f
        private const val LABEL_MARGIN = 14f
        private const val SNOOZE_LABEL = "Soneca"
        private const val DISMISS_LABEL = "Desativar"
        private const val LENGTH_LABEL = "Tempo"
        private const val ALL_LABEL = "Todos"
    }
}
