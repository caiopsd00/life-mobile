package expo.modules.lifealarm

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextClock
import android.widget.TextView
import kotlin.math.min
import kotlin.math.roundToInt

/** The alarm screen, over the lock screen: the time, the name and the slider that snoozes or turns the alarm off. */
class RingActivity : Activity() {
    private lateinit var title: TextView
    private lateinit var missed: TextView
    private lateinit var queueBadge: TextView
    private lateinit var slider: AlarmSlider
    private lateinit var pull: PullSlider
    /** Only on the alarm of the list of prices, which can wait longer than the pull gives. */
    private lateinit var later: View
    /** The user snoozed a panel's alarm, which opens its case: where the app goes once the queue is empty. */
    private var openPanel: String? = null
    private lateinit var content: View
    private lateinit var lengths: LongSnoozePanel
    private lateinit var closingPanel: ClosingPanel
    private val closer = Handler(Looper.getMainLooper())
    private var closingShown = false
    private var displayed: RingingAlarm? = null
    private val render: (RingingAlarm?) -> Unit = { alarm ->
        val changed = displayed?.commandKey != alarm?.commandKey
        val wasShowing = displayed != null
        displayed = alarm
        if (alarm == null) {
            val message = RingScreen.closing
            RingScreen.closing = null
            when {
                closingShown -> Unit
                // Waits for the OK even if the screen was opened again meanwhile.
                RingScreen.summary -> showSummary()
                openPanel != null -> showPanel()
                message != null && wasShowing -> showClosing(message)
                else -> finish()
            }
        } else {
            if (closingShown) hideClosing()
            if (hasWindowFocus()) recordFocus(alarm)
            title.text = alarm.title
            title.visibility = if (alarm.title.isBlank()) View.GONE else View.VISIBLE
            missed.text = missedText(this, alarm)
            missed.visibility = if (alarm.missedAt == null) View.GONE else View.VISIBLE
            val waiting = runCatching { AlarmQueue.queued(this) }.getOrDefault(1) - 1
            queueBadge.text = "+$waiting na fila"
            queueBadge.contentDescription = if (waiting == 1) "Mais 1 despertador na fila" else "Mais $waiting despertadores na fila"
            queueBadge.visibility = if (waiting > 0) View.VISIBLE else View.GONE
            val domo = domoAlarm(alarm.job)
            pull.visibility = if (domo) View.VISIBLE else View.GONE
            slider.visibility = if (domo) View.GONE else View.VISIBLE
            later.visibility = if (domo) View.VISIBLE else View.GONE
            pull.onPull = {
                val place = OpenedAlarm.placeOf(alarm.job)
                openPanel = place
                // Kept even if the phone stays locked: the next opening of the app goes there.
                OpenedAlarm.tapped(this, place)
                startService(ringAction(this, SNOOZE, alarm))
            }
            val snooze = snoozeMinutes(alarm.job)
            // Only for screen readers: on the screen, the labels of the slider are enough.
            slider.contentDescription = "Deslize para a esquerda para soneca de ${snoozeLength(snooze)} ou para a direita para desativar." +
                if (customTone(alarm.job)) " Os botões de volume não agem neste despertador." else ""
            slider.onSnooze = { startService(ringAction(this, SNOOZE, alarm)) }
            slider.onSnoozeAll = { startService(ringAction(this, SNOOZE_QUEUE, alarm)) }
            val chooseLength = {
                lengths.show("Soneca longa", plural = false, longest = AirDomoWatch.longestSnooze(this, alarm.job)) { minutes -> startService(ringAction(this, SNOOZE, alarm, minutes)) }
            }
            slider.onChooseLength = chooseLength
            later.setOnClickListener { chooseLength() }
            slider.onChooseAllLength = {
                val count = runCatching { AlarmQueue.queued(this) }.getOrDefault(1)
                lengths.show("Soneca longa · todos os $count", plural = true) { minutes -> startService(ringAction(this, SNOOZE_QUEUE, alarm, minutes)) }
            }
            slider.queued = { runCatching { AlarmQueue.queued(this) }.getOrDefault(1) }
            slider.onDismiss = { startService(ringAction(this, DISMISS, alarm)) }
            if (changed) {
                slider.reset()
                pull.reset()
                lengths.hide()
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AlarmDiagnostics.recordCrashes(this)
        intent.data?.lastPathSegment?.let { AlarmDiagnostics.markOnce(this, it, "activityCreatedAt") }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        // Some OEM builds still read only the window flags when deciding
        // whether an activity may cover the keyguard. They never unlock it.
        window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = RingColors.BACKDROP
        window.navigationBarColor = RingColors.BACKDROP

        // Waking eyes must find the time and the name at once: the screen has no other text besides the actions.
        val logo = ImageView(this).apply {
            setImageResource(applicationInfo.icon)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        // Sized by the screen, not by the font setting, so it stays large and never overflows.
        val clockSize = resources.displayMetrics.run { min(widthPixels, heightPixels) } * 0.26f
        val clock = TextClock(this).apply {
            format24Hour = "HH:mm"
            format12Hour = "h:mm"
            setTextSize(TypedValue.COMPLEX_UNIT_PX, clockSize)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            letterSpacing = -0.02f
            includeFontPadding = false
            gravity = Gravity.CENTER
            maxLines = 1
            setTextColor(Color.WHITE)
        }
        // In 12-hour mode a small AM/PM sits beside the time; in 24-hour mode it stays empty.
        val meridiem = TextClock(this).apply {
            format24Hour = ""
            format12Hour = "a"
            textSize = 26f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            includeFontPadding = false
            setTextColor(RingColors.MUTED)
            setPadding(dp(6), 0, 0, 0)
            visibility = if (DateFormat.is24HourFormat(this@RingActivity)) View.GONE else View.VISIBLE
        }
        val time = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            isBaselineAligned = true
            addView(clock, LinearLayout.LayoutParams(-2, -2))
            addView(meridiem, LinearLayout.LayoutParams(-2, -2))
        }
        title = TextView(this).apply {
            textSize = 38f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            gravity = Gravity.CENTER
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.rgb(236, 238, 240))
            setPadding(0, dp(40), 0, 0)
        }
        // An alarm that could not ring in its time, as with the phone off: the clock above does not say when it was due.
        missed = TextView(this).apply {
            textSize = 20f
            gravity = Gravity.CENTER
            setTextColor(RingColors.LIME)
            setPadding(0, dp(10), 0, 0)
            visibility = View.GONE
        }
        // Other alarms waiting behind this one: in the logo's lime, so a queue is never missed.
        queueBadge = TextView(this).apply {
            textSize = 18f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(RingColors.BACKDROP)
            setPadding(dp(16), dp(6), dp(16), dp(6))
            background = GradientDrawable().apply { cornerRadius = dp(18).toFloat(); setColor(RingColors.LIME) }
            visibility = View.GONE
        }
        slider = AlarmSlider(this)
        pull = PullSlider(this).apply { visibility = View.GONE }
        later = pill("Soneca longa", RingColors.LIME, Color.rgb(36, 40, 45), Color.rgb(54, 59, 66)) {}.apply { visibility = View.GONE }

        // Time and name sit a little higher and the slider a little lower, so the screen breathes.
        val main = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(time, LinearLayout.LayoutParams(-1, -2))
            addView(title, LinearLayout.LayoutParams(-1, -2))
            addView(missed, LinearLayout.LayoutParams(-1, -2))
            addView(queueBadge, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(14) })
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
            // The slider draws the ways of its L outside its own bounds.
            clipChildren = false
            addView(logo, LinearLayout.LayoutParams(dp(26), dp(26)).apply { gravity = Gravity.CENTER_HORIZONTAL })
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.8f))
            addView(main, LinearLayout.LayoutParams(-1, -2))
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.6f).apply { topMargin = dp(48) })
            addView(slider, LinearLayout.LayoutParams(-1, -2))
            addView(pull, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL })
            addView(later, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(18) })
            addView(View(this@RingActivity), LinearLayout.LayoutParams(-1, 0, 0.25f).apply { topMargin = dp(AlarmSlider.WAY.roundToInt()) })
        }
        content = root
        lengths = LongSnoozePanel(this)
        closingPanel = ClosingPanel(this, lengths) {
            RingScreen.confirmed()
            if (openPanel != null) showPanel() else finish()
        }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            // A soft glow behind the time keeps the dark screen easy on waking eyes.
            background = GradientDrawable().apply {
                gradientType = GradientDrawable.RADIAL_GRADIENT
                colors = intArrayOf(Color.rgb(38, 44, 22), RingColors.BACKDROP)
                gradientRadius = resources.displayMetrics.widthPixels * 0.9f
                setGradientCenter(0.5f, 0.42f)
            }
            addView(root)
        }
        setContentView(FrameLayout(this).apply {
            background = scroll.background
            scroll.background = null
            addView(scroll, FrameLayout.LayoutParams(-1, -1))
            // The lengths also open over the list of the queue that snoozed.
            addView(closingPanel, FrameLayout.LayoutParams(-1, -1))
            addView(lengths, FrameLayout.LayoutParams(-1, -1))
        })
        // Listen for the whole lifetime, not only while started: a screen left
        // stopped behind the keyguard must still close when its turn ends.
        RingScreen.listeners.add(render)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val alarm = displayed ?: return super.dispatchKeyEvent(event)
        if (event.keyCode != KeyEvent.KEYCODE_VOLUME_UP && event.keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) {
            return super.dispatchKeyEvent(event)
        }
        // An alarm with its own tone ignores the volume keys: only an action on the screen handles it.
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 && !needsAction(alarm.job)) {
            startService(ringAction(this, SNOOZE_ALL, alarm))
        }
        // Consume the release and repeats so holding a key cannot snooze the next turn or lower the alarm.
        return true
    }

    override fun onStart() {
        super.onStart()
        RingScreen.visible = true
        attach(intent)
    }

    /** A closing screen no longer shows the next alarm, so its notification must open a new one. */
    override fun finish() {
        RingScreen.visible = false
        super.finish()
    }

    override fun onStop() {
        RingScreen.visible = false
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        attach(intent)
    }

    private fun attach(intent: Intent) {
        val key = intent.data?.lastPathSegment
        val live = RingScreen.alarm
        val alarm = live ?: key?.let { AlarmQueue.activeForScreen(this, it) }
        render(alarm)
        if (alarm == null) return
        if (key == alarm.commandKey) when (intent.action) {
            OPEN_FULL_SCREEN -> AlarmDiagnostics.markOnce(this, key, "automaticScreenAt")
            OPEN_DIRECTLY -> AlarmDiagnostics.markOnce(this, key, "directScreenAt")
        }
        if (live == null) {
            // A system launch can restore this activity before the sticky
            // service. Resume only the unexpired turn found in native storage.
            val resume = Intent(this, RingService::class.java).setAction(RESUME_RINGING)
            try {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(resume) else startService(resume)
            } catch (error: RuntimeException) {
                AlarmDiagnostics.failure(this, "Retomada do serviço na tela do alarme", error)
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        displayed?.let(::recordFocus)
        // The notifications over this screen also move and turn off the alarms of the list.
        closingPanel.refresh()
    }

    private fun recordFocus(alarm: RingingAlarm) {
        RingScreen.lastShownKey = alarm.commandKey
        AlarmDiagnostics.markOnce(this, alarm.commandKey, "screenAt")
    }

    override fun onDestroy() {
        closer.removeCallbacksAndMessages(null)
        RingScreen.listeners.remove(render)
        super.onDestroy()
    }

    @Deprecated("Android 13 and later use each panel's own callback")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (lengths.isOpen) lengths.hide()
        else if (!closingPanel.waitsForOk) super.onBackPressed()
    }

    /** Opens the app on what waits for the host, asking for the phone's own lock first. */
    private fun showPanel() {
        val place = openPanel ?: return finish()
        openPanel = null
        fun open() {
            // Pulled before the first unlock, it was not kept.
            OpenedAlarm.tapped(this, place)
            packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
            finish()
        }
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (Build.VERSION.SDK_INT < 26 || !keyguard.isKeyguardLocked) return open()
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = open()
            override fun onDismissCancelled() = finish()
            override fun onDismissError() = finish()
        })
    }

    /** A soft 2-second confirmation of what the user did to the last alarm, then the screen closes. */
    private fun showClosing(message: Pair<String, String>) {
        closingShown = true
        closingPanel.showMessage(message)
        content.animate().alpha(0f).setDuration(350).start()
        closer.postDelayed({ closingPanel.leave { finish() } }, 1_700L)
    }

    private fun showSummary() {
        closingShown = true
        // Nothing rings anymore: the screen may turn off by itself, and the list is still there when it turns on.
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        lengths.hide()
        closingPanel.showSummary()
        content.animate().alpha(0f).setDuration(350).start()
    }

    /** Another alarm started during the confirmation: show it instead. */
    private fun hideClosing() {
        closingShown = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        closer.removeCallbacksAndMessages(null)
        lengths.hide()
        closingPanel.hide()
        content.animate().cancel()
        content.alpha = 1f
    }
}
