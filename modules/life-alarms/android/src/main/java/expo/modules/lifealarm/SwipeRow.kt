package expo.modules.lifealarm

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * One alarm of the list after the whole queue snoozed, as the handle of the alarm screen: drag the [card] left to snooze it
 * again, right to dismiss it, or left and then up to choose a longer snooze. What each side does shows under the card as
 * it moves, and nothing happens if it is let go halfway.
 */
@SuppressLint("ViewConstructor")
internal class SwipeRow(context: Context, private val card: View) : FrameLayout(context) {
    var onSnooze: (() -> Unit)? = null
    var onDismiss: (() -> Unit)? = null
    var onChooseLength: (() -> Unit)? = null

    private val density = resources.displayMetrics.density
    private fun dp(value: Float) = value * density
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private val lime = Color.rgb(202, 226, 17)
    private val coral = Color.rgb(242, 142, 130)

    private fun side(label: String, color: Int, gravity: Int) = TextView(context).apply {
        text = label
        textSize = 17f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        setTextColor(color)
        this.gravity = gravity or Gravity.CENTER_VERTICAL
        setPadding(dp(22f).toInt(), 0, dp(22f).toInt(), 0)
        alpha = 0f
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    /** Shown at the right as the card goes left, and at the left as it goes right. */
    private val snoozeSide = side(SNOOZE_HINT, lime, Gravity.END)
    private val dismissSide = side("Desativar", coral, Gravity.START)

    private var downX = 0f
    private var downY = 0f
    private var turnY = 0f
    private var dragging = false
    private var done = false
    /** -1 snooze, 1 dismiss, 0 none; and whether the card went up after going left. */
    private var armed = 0
    private var lifted = false
    private val threshold get() = max(dp(96f), width * 0.3f)
    private val snoozeAction = View.generateViewId()
    private val dismissAction = View.generateViewId()
    private val lengthAction = View.generateViewId()

    init {
        background = GradientDrawable().apply {
            cornerRadius = dp(20f)
            setColor(Color.rgb(24, 27, 30))
        }
        addView(dismissSide, LayoutParams(-1, -1))
        addView(snoozeSide, LayoutParams(-1, -1))
        addView(card, LayoutParams(-1, -2))
        isFocusable = true
    }

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { downX = event.x; downY = event.y; dragging = false }
            MotionEvent.ACTION_MOVE -> if (startsDrag(event)) return true
        }
        return false
    }

    /** A sideways move takes the touch from the list, which keeps the vertical ones to scroll. */
    private fun startsDrag(event: MotionEvent): Boolean {
        if (dragging || done) return dragging
        val dx = event.x - downX
        if (abs(dx) <= slop || abs(dx) <= abs(event.y - downY)) return false
        dragging = true
        parent?.requestDisallowInterceptTouchEvent(true)
        return true
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (done) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { downX = event.x; downY = event.y; dragging = false; return true }
            MotionEvent.ACTION_MOVE -> {
                if (!startsDrag(event)) return true
                val dx = event.x - downX
                card.translationX = dx
                val nowArmed = when {
                    dx <= -threshold -> -1
                    dx >= threshold -> 1
                    else -> 0
                }
                if (nowArmed != armed) {
                    armed = nowArmed
                    turnY = event.y
                    if (armed != 0) performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                }
                // After going left, going up chooses the length: the card follows a little.
                val up = if (armed < 0) max(0f, turnY - event.y) else 0f
                card.translationY = -min(up, dp(48f)) * 0.5f
                val nowLifted = up >= dp(44f)
                if (nowLifted != lifted) {
                    lifted = nowLifted
                    if (lifted) performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    snoozeSide.text = if (lifted) LENGTH_HINT else SNOOZE_HINT
                }
                snoozeSide.alpha = if (dx < 0) min(1f, -dx / threshold) else 0f
                dismissSide.alpha = if (dx > 0) min(1f, dx / threshold) else 0f
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val wasDragging = dragging
                dragging = false
                parent?.requestDisallowInterceptTouchEvent(false)
                if (!wasDragging) return true
                val up = event.actionMasked == MotionEvent.ACTION_UP
                when {
                    up && lifted -> { back(); onChooseLength?.invoke() }
                    up && armed != 0 -> finish(armed)
                    else -> back()
                }
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    private fun back() {
        armed = 0
        lifted = false
        snoozeSide.text = SNOOZE_HINT
        card.animate().translationX(0f).translationY(0f).setDuration(320).setInterpolator(OvershootInterpolator(1.4f)).start()
        snoozeSide.animate().alpha(0f).setDuration(200).start()
        dismissSide.animate().alpha(0f).setDuration(200).start()
    }

    /** The card leaves to the chosen side; the list then shows the alarm with its new outcome. */
    private fun finish(direction: Int) {
        done = true
        performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        card.animate().translationX(direction * width.toFloat()).translationY(0f).setDuration(160).setInterpolator(DecelerateInterpolator())
            .withEndAction { if (direction < 0) onSnooze?.invoke() else onDismiss?.invoke() }.start()
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, "Soneca"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(dismissAction, "Desativar"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(lengthAction, "Escolher o tempo da soneca"))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        snoozeAction -> { onSnooze?.invoke(); true }
        dismissAction -> { onDismiss?.invoke(); true }
        lengthAction -> { onChooseLength?.invoke(); true }
        else -> super.performAccessibilityAction(action, arguments)
    }

    private companion object {
        // Two short lines fit the space the card leaves at its side.
        const val SNOOZE_HINT = "Soneca\n↑ tempo"
        const val LENGTH_HINT = "Tempo ↑"
    }
}
