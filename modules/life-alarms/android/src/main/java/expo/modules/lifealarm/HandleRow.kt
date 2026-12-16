package expo.modules.lifealarm

import android.annotation.SuppressLint
import android.content.Context
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import kotlin.math.abs

/**
 * One alarm of the list after the whole queue snoozed. Touching the [card] brings the alarm screen's own handle over it, in
 * [layer], and the same finger drags it; the card stays still. Going up or down first scrolls the list instead.
 */
@SuppressLint("ViewConstructor")
internal class HandleRow(context: Context, card: View, private val layer: HandleLayer) : FrameLayout(context) {
    var onSnooze: () -> Unit = {}
    var onDismiss: () -> Unit = {}
    var onChooseLength: () -> Unit = {}
    /** For the alarms that return with this one, and how many they are. */
    var onSnoozeAll: () -> Unit = {}
    var onChooseAllLength: () -> Unit = {}
    var together = 1

    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private val snoozeAction = View.generateViewId()
    private val dismissAction = View.generateViewId()
    private val lengthAction = View.generateViewId()

    init {
        addView(card, LayoutParams(-1, -2))
        isFocusable = true
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                return layer.take(this, event)
            }
            // A sideways move takes the touch from the list, which keeps the vertical ones to scroll.
            MotionEvent.ACTION_MOVE -> abs(event.x - downX).let {
                if (it > slop && it > abs(event.y - downY)) parent?.requestDisallowInterceptTouchEvent(true)
            }
        }
        layer.follow(event)
        return true
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(snoozeAction, "Soneca"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(dismissAction, "Desativar"))
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(lengthAction, "Escolher o tempo da soneca"))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
        snoozeAction -> { onSnooze(); true }
        dismissAction -> { onDismiss(); true }
        lengthAction -> { onChooseLength(); true }
        else -> super.performAccessibilityAction(action, arguments)
    }
}

/**
 * The layer over the [list] where the handle shows, above the row being touched and nowhere else. It is one for all the
 * rows because the handle draws its ways outside its own bounds, which the list would cut. The touches stay with the rows.
 */
@SuppressLint("ViewConstructor")
internal class HandleLayer(context: Context, private val list: View) : FrameLayout(context) {
    private val slider = AlarmSlider(context, grabAnywhere = true).apply {
        visibility = View.INVISIBLE
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        onRest = { leave() }
    }
    private val appear = Runnable { show() }

    init {
        clipChildren = false
        // Always laid out, so the first touch already finds its size.
        addView(slider, LayoutParams(-1, -2).apply { marginStart = context.dp(20); marginEnd = context.dp(20) })
    }

    override fun dispatchTouchEvent(event: MotionEvent) = false

    /** A touch on [row] begins. False while the action of the previous one is still finishing. */
    fun take(row: HandleRow, event: MotionEvent): Boolean {
        if (slider.done) return false
        clear()
        slider.onSnooze = { leave(); row.onSnooze() }
        slider.onDismiss = { leave(); row.onDismiss() }
        slider.onSnoozeAll = { leave(); row.onSnoozeAll() }
        slider.onChooseLength = { row.onChooseLength() }
        slider.onChooseAllLength = { row.onChooseAllLength() }
        slider.queued = { row.together }
        val place = IntArray(2).also(row::getLocationInWindow)[1] - IntArray(2).also(::getLocationInWindow)[1]
        slider.translationY = place + (row.height - slider.height) / 2f
        slider.dispatchTouchEvent(event)
        // Scrolling the list also begins with a touch: the handle waits the moment Android waits to call it a tap.
        postDelayed(appear, ViewConfiguration.getTapTimeout().toLong())
        return true
    }

    fun follow(event: MotionEvent) {
        slider.dispatchTouchEvent(event)
        when (event.actionMasked) {
            // Even a short tap shows what can be dragged.
            MotionEvent.ACTION_UP -> show()
            MotionEvent.ACTION_CANCEL -> leave()
        }
    }

    private fun show() {
        removeCallbacks(appear)
        if (slider.visibility == View.VISIBLE) return
        slider.visibility = View.VISIBLE
        slider.animate().alpha(1f).setDuration(120).start()
        list.animate().alpha(0.35f).setDuration(120).start()
    }

    private fun leave() {
        removeCallbacks(appear)
        slider.animate().alpha(0f).setDuration(180).withEndAction { clear() }.start()
        list.animate().alpha(1f).setDuration(180).start()
    }

    /** Hidden at once and ready for another touch. */
    fun clear() {
        // First the handle: an animation cut short still ends in what the user chose.
        slider.reset()
        removeCallbacks(appear)
        slider.animate().cancel()
        list.animate().cancel()
        slider.visibility = View.INVISIBLE
        slider.alpha = 0f
        list.alpha = 1f
    }
}
