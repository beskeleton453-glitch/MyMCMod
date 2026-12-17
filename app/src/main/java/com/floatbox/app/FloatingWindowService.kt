package com.floatbox.app

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.content.ClipboardManager
import android.net.TrafficStats
import android.view.Choreographer
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.GridLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import java.util.UUID
import kotlin.math.abs

class FloatingWindowService : Service() {

    companion object {
        const val CHANNEL_ID = "floatbox_overlay_channel"
        const val NOTIF_ID = 1001

        const val ACTION_START = "com.floatbox.START"
        const val ACTION_STOP = "com.floatbox.STOP"
        const val ACTION_OPEN_MENU = "com.floatbox.OPEN_MENU"
        const val ACTION_OPEN_APP = "com.floatbox.OPEN_APP"
        const val ACTION_REFRESH = "com.floatbox.REFRESH"
        const val EXTRA_APP_ID = "app_id"
        const val EXTRA_APP_TITLE = "app_title"
    }

    private lateinit var wm: WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var bubbleView: View? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var isBubbleDocked = false
    private var bubbleOnLeft = false

    private var menuView: View? = null
    private var blueFilterView: View? = null
    private var fullscreenOverlay: FrameLayout? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var fullscreenHostWinId: String? = null
    private var acControlBar: View? = null
    private val acTargets = mutableListOf<Pair<View, WindowManager.LayoutParams>>()
    private var acIntervalMs: Long = 150L
    private var acRepeatCycles: Int = 0
    private var crosshairView: View? = null
    private var keepOnView: View? = null
    private var netPillView: TextView? = null
    private var netPillRunnable: Runnable? = null
    private var fpsPillView: TextView? = null
    private var fpsRunning = false
    private var edgeGestureView: View? = null
    private var clipListener: ClipboardManager.OnPrimaryClipChangedListener? = null

    private data class FloatWin(
        val id: String,
        val appId: String,
        val title: String,
        val root: LinearLayout,
        val header: LinearLayout,
        val urlBar: LinearLayout?,
        val bodyContainer: FrameLayout,
        val framelessPill: TextView,
        val resizeHandle: ImageView,
        val params: WindowManager.LayoutParams,
        val webView: WebView,
        var dropdown: View? = null,
        var isMinimized: Boolean = false,
        var isMaximized: Boolean = false,
        var isFrameless: Boolean = false,
        var isMinimalFrame: Boolean = false,
        var confirmClose: Boolean = false,
        var savedX: Int = 0,
        var savedY: Int = 0,
        var savedW: Int = 0,
        var savedH: Int = 0
    )

    private val windows = linkedMapOf<String, FloatWin>()
    private val autoDockRunnable = Runnable { dockBubbleToEdge() }

    private fun overlayType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
    private fun screenMetrics(): DisplayMetrics = resources.displayMetrics
    private fun prefs() = getSharedPreferences("floatbox_prefs", Context.MODE_PRIVATE)

    override fun onCreate() {
        super.onCreate()
        wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        createNotificationChannel()
        startForeground(NOTIF_ID, buildNotification())
        registerClipboardListener()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "Vui lòng cấp quyền hiển thị trên ứng dụng khác", Toast.LENGTH_LONG).show()
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_OPEN_MENU -> {
                ensureBubble()
                toggleMenu(show = true)
            }
            ACTION_OPEN_APP -> {
                ensureBubble()
                val appId = intent.getStringExtra(EXTRA_APP_ID) ?: return START_STICKY
                val title = intent.getStringExtra(EXTRA_APP_TITLE) ?: appId
                openAppWindow(appId, title)
            }
            ACTION_REFRESH -> {
                ensureBubble()
                applySettings()
            }
            else -> {
                ensureBubble()
                if (prefs().getBoolean(AppletStore.KEY_BLUE_FILTER_ON, false)) {
                    updateBlueLightFilter(
                        true,
                        prefs().getInt(AppletStore.KEY_BLUE_FILTER_ALPHA, 30),
                        prefs().getInt(AppletStore.KEY_BLUE_FILTER_WARMTH, 70)
                    )
                }
            }
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        mainHandler.removeCallbacks(autoDockRunnable)
        exitFullscreen()
        closeMenu()
        windows.values.toList().forEach {
            it.dropdown?.let { d -> runCatching { wm.removeView(d) } }
            runCatching { it.webView.destroy() }
            runCatching { wm.removeView(it.root) }
        }
        windows.clear()
        bubbleView?.let { runCatching { wm.removeView(it) } }
        bubbleView = null
        blueFilterView?.let { runCatching { wm.removeView(it) } }
        blueFilterView = null
        setCrosshair(false, "#22C55E", 30); setKeepScreenOn(false); setNetSpeedPill(false); setFpsPingPill(false); setEdgeGesture(false); hideAutoClickOverlay(); super.onDestroy()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notif_channel_name),
                NotificationManager.IMPORTANCE_LOW
            )
            ch.setShowBadge(false)
            getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openMain = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val openMenu = PendingIntent.getService(
            this, 1, Intent(this, FloatingWindowService::class.java).setAction(ACTION_OPEN_MENU),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopSvc = PendingIntent.getService(
            this, 2, Intent(this, FloatingWindowService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_floatbox)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(getString(R.string.notif_text))
            .setContentIntent(openMain)
            .setOngoing(true)
            .addAction(R.drawable.ic_floatbox, "Mở Menu", openMenu)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Tắt", stopSvc)
            .build()
    }

    // ──────────────────────────────────────────────
    // COMPACT BUBBLE + SMOOTH 10s AUTO-DOCK
    // ──────────────────────────────────────────────
    @SuppressLint("ClickableViewAccessibility")
    private fun ensureBubble() {
        if (bubbleView != null) return
        val sizePx = dp(AppletStore.getBubbleSizeDp(this))
        val container = FrameLayout(this).apply {
            background = getDrawable(R.drawable.bg_bubble)
            elevation = dp(6).toFloat()
            scaleX = 0.2f
            scaleY = 0.2f
            alpha = 0f
        }
        val icon = ImageView(this).apply {
            setImageResource(R.drawable.ic_floatbox)
            val pad = dp(9)
            setPadding(pad, pad, pad, pad)
        }
        container.addView(icon, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ))

        val dm = screenMetrics()
        val params = WindowManager.LayoutParams(
            sizePx, sizePx, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dm.widthPixels - sizePx - dp(6)
            y = (dm.heightPixels * 0.36f).toInt()
        }

        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var moved = false

        container.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    wakeBubble()
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    v.animate().scaleX(0.9f).scaleY(0.9f).setDuration(90).start()
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downX).toInt()
                    val dy = (event.rawY - downY).toInt()
                    if (abs(dx) > dp(4) || abs(dy) > dp(4)) moved = true
                    if (moved) {
                        params.x = (startX + dx).coerceIn(-dp(12), dm.widthPixels - params.width + dp(12))
                        params.y = (startY + dy).coerceIn(dp(24), dm.heightPixels - params.height - dp(24))
                        runCatching { wm.updateViewLayout(v, params) }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    v.animate().scaleX(1f).scaleY(1f).setDuration(140).setInterpolator(OvershootInterpolator(1.6f)).start()
                    if (!moved) toggleMenu() else snapBubbleToNearestEdge()
                    scheduleAutoDock()
                    true
                }
                else -> false
            }
        }

        bubbleView = container
        bubbleParams = params
        runCatching { wm.addView(container, params) }
        container.animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(260)
            .setInterpolator(OvershootInterpolator(1.4f)).start()
        scheduleAutoDock()
    }

    private fun scheduleAutoDock() {
        mainHandler.removeCallbacks(autoDockRunnable)
        val delaySec = AppletStore.getAutoDockSec(this)
        if (delaySec > 0) mainHandler.postDelayed(autoDockRunnable, delaySec * 1000L)
    }

    private fun snapBubbleToNearestEdge() {
        val v = bubbleView ?: return
        val p = bubbleParams ?: return
        val dm = screenMetrics()
        bubbleOnLeft = (p.x + p.width / 2) < (dm.widthPixels / 2)
        p.x = if (bubbleOnLeft) dp(4) else (dm.widthPixels - p.width - dp(4))
        runCatching { wm.updateViewLayout(v, p) }
    }

    private fun dockBubbleToEdge() {
        if (menuView != null) { scheduleAutoDock(); return }
        val v = bubbleView ?: return
        val p = bubbleParams ?: return
        val dm = screenMetrics()
        bubbleOnLeft = (p.x + p.width / 2) < (dm.widthPixels / 2)
        val tuck = (p.width * 0.58f).toInt()
        p.x = if (bubbleOnLeft) -tuck else (dm.widthPixels - p.width + tuck)
        isBubbleDocked = true
        v.animate().alpha(0.35f).scaleX(0.88f).scaleY(0.88f).setDuration(300)
            .setInterpolator(DecelerateInterpolator()).start()
        runCatching { wm.updateViewLayout(v, p) }
    }

    private fun wakeBubble() {
        val v = bubbleView ?: return
        val p = bubbleParams ?: return
        val dm = screenMetrics()
        if (isBubbleDocked) {
            p.x = if (bubbleOnLeft) dp(6) else (dm.widthPixels - p.width - dp(6))
            isBubbleDocked = false
            runCatching { wm.updateViewLayout(v, p) }
        }
        v.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(180)
            .setInterpolator(OvershootInterpolator(1.3f)).start()
        scheduleAutoDock()
    }

    fun applySettings() {
        val sizePx = dp(AppletStore.getBubbleSizeDp(this))
        bubbleView?.let { v ->
            bubbleParams?.let { p ->
                p.width = sizePx
                p.height = sizePx
                runCatching { wm.updateViewLayout(v, p) }
            }
        }
        val alpha = AppletStore.getWindowAlpha(this)
        windows.values.forEach { it.root.alpha = alpha }
        scheduleAutoDock()
    }

    // ──────────────────────────────────────────────
    // BLUE LIGHT FILTER OVERLAY
    // ──────────────────────────────────────────────
    fun updateBlueLightFilter(enabled: Boolean, alphaPercent: Int, warmthPercent: Int) {
        prefs().edit()
            .putBoolean(AppletStore.KEY_BLUE_FILTER_ON, enabled)
            .putInt(AppletStore.KEY_BLUE_FILTER_ALPHA, alphaPercent)
            .putInt(AppletStore.KEY_BLUE_FILTER_WARMTH, warmthPercent)
            .apply()
        if (!enabled) {
            blueFilterView?.let { runCatching { wm.removeView(it) } }
            blueFilterView = null
            return
        }
        val a = ((alphaPercent.coerceIn(5, 75) / 100f) * 255).toInt()
        val g = (180 - (warmthPercent.coerceIn(0, 100) * 0.9f)).toInt().coerceIn(60, 190)
        val b = (80 - (warmthPercent.coerceIn(0, 100) * 0.7f)).toInt().coerceIn(0, 90)
        val color = Color.argb(a, 255, g, b)
        if (blueFilterView == null) {
            val v = View(this).apply { setBackgroundColor(color) }
            val p = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT
            )
            blueFilterView = v
            runCatching { wm.addView(v, p) }
        } else {
            blueFilterView?.setBackgroundColor(color)
        }
    }

    // ──────────────────────────────────────────────
    // FULLSCREEN VIDEO OVERLAY (YOUTUBE / TIKTOK)
    // ──────────────────────────────────────────────
    private fun showFullscreenVideo(view: View, callback: WebChromeClient.CustomViewCallback) {
        exitFullscreen()
        val container = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(view, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            ))
        }
        val closePill = TextView(this).apply {
            text = "✕ Thu nhỏ"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(6), dp(12), dp(6))
            background = GradientDrawable().apply {
                setColor(Color.argb(170, 15, 23, 42))
                cornerRadius = dp(18).toFloat()
            }
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.END
            ).apply {
                topMargin = dp(28)
                marginEnd = dp(14)
            }
            setOnClickListener { exitFullscreen() }
        }
        container.addView(closePill)

        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_FULLSCREEN,
            PixelFormat.TRANSLUCENT
        )
        fullscreenOverlay = container
        fullscreenCallback = callback
        runCatching { wm.addView(container, p) }
    }

    private fun showVideoInsideWindow(winId: String, view: View, callback: WebChromeClient.CustomViewCallback) {
        val win = windows[winId] ?: return
        exitFullscreen()
        val holder = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(view, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            ))
        }
        val exitBtn = TextView(this).apply {
            text = "✕"
            setTextColor(Color.WHITE)
            textSize = 13f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                setColor(Color.argb(180, 15, 23, 42))
                shape = GradientDrawable.OVAL
            }
            layoutParams = FrameLayout.LayoutParams(dp(26), dp(26), Gravity.TOP or Gravity.END).apply {
                topMargin = dp(6); marginEnd = dp(6)
            }
            setOnClickListener { exitFullscreen() }
        }
        holder.addView(exitBtn)
        win.bodyContainer.addView(holder, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ))
        fullscreenOverlay = holder
        fullscreenHostWinId = winId
        fullscreenCallback = callback
    }

    private fun exitFullscreen() {
        fullscreenCallback?.let { runCatching { it.onCustomViewHidden() } }
        fullscreenCallback = null
        fullscreenOverlay?.let { ov ->
            val parent = ov.parent as? ViewGroup
            if (parent != null) parent.removeView(ov) else runCatching { wm.removeView(ov) }
        }
        fullscreenOverlay = null
        fullscreenHostWinId = null
    }

    // ──────────────────────────────────────────────
    // REAL FLOATING MULTI-TARGET AUTO CLICKER
    // ──────────────────────────────────────────────
    @SuppressLint("ClickableViewAccessibility")
    fun showAutoClickOverlay(intervalMs: Long, repeatCycles: Int) {
        acIntervalMs = intervalMs.coerceAtLeast(35L)
        acRepeatCycles = repeatCycles
        if (acControlBar != null) return
        val dm = screenMetrics()

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(5), dp(6), dp(5), dp(6))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#E60F172A"))
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), Color.parseColor("#38BDF8"))
            }
            elevation = dp(10).toFloat()
        }

        val playBtn = TextView(this).apply {
            text = "▶"
            textSize = 15f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#4ADE80"))
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34))
        }

        fun acBtn(txt: String, col: String, onClick: () -> Unit): TextView = TextView(this).apply {
            text = txt
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor(col))
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(32))
            setOnClickListener { onClick() }
        }

        playBtn.setOnClickListener {
            if (AutoClickAccessibilityService.isRunningAutoClick) {
                AutoClickAccessibilityService.stopClicking()
                playBtn.text = "▶"
                playBtn.setTextColor(Color.parseColor("#4ADE80"))
            } else {
                if (AutoClickAccessibilityService.instance == null) {
                    Toast.makeText(this, "Hãy bật Trợ năng cho FloatBox Pro trước!", Toast.LENGTH_LONG).show()
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    return@setOnClickListener
                }
                if (acTargets.isEmpty()) addAutoClickTarget()
                val pts = acTargets.map { (_, p) ->
                    val loc = IntArray(2)
                    val cx = p.x + p.width / 2f
                    val cy = p.y + p.height / 2f
                    ClickPoint(cx, cy)
                }
                AutoClickAccessibilityService.startMultiClicking(pts, acIntervalMs, acRepeatCycles)
                playBtn.text = "⏸"
                playBtn.setTextColor(Color.parseColor("#FACC15"))
            }
        }

        bar.addView(playBtn)
        bar.addView(acBtn("+", "#38BDF8") { addAutoClickTarget() })
        bar.addView(acBtn("−", "#F87171") { removeLastAutoClickTarget() })
        bar.addView(acBtn("✕", "#94A3B8") { hideAutoClickOverlay() })

        val bp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(8)
            y = (dm.heightPixels * 0.42f).toInt()
        }

        var dX = 0f; var dY = 0f; var sX = 0; var sY = 0
        bar.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> { dX = ev.rawX; dY = ev.rawY; sX = bp.x; sY = bp.y; false }
                MotionEvent.ACTION_MOVE -> {
                    if (abs(ev.rawX - dX) > dp(6) || abs(ev.rawY - dY) > dp(6)) {
                        bp.x = (sX + (ev.rawX - dX).toInt()).coerceIn(0, dm.widthPixels - dp(44))
                        bp.y = (sY + (ev.rawY - dY).toInt()).coerceIn(dp(24), dm.heightPixels - dp(120))
                        runCatching { wm.updateViewLayout(bar, bp) }
                        true
                    } else false
                }
                else -> false
            }
        }

        acControlBar = bar
        runCatching { wm.addView(bar, bp) }
        addAutoClickTarget()
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun addAutoClickTarget() {
        val dm = screenMetrics()
        val num = acTargets.size + 1
        val size = dp(38)
        val circle = TextView(this).apply {
            text = "$num"
            setTextColor(Color.WHITE)
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.argb(120, 56, 189, 248))
                setStroke(dp(2), Color.parseColor("#E0F2FE"))
            }
        }
        val p = WindowManager.LayoutParams(
            size, size, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dm.widthPixels / 2 - size / 2 + (num - 1) * dp(26)
            y = dm.heightPixels / 2 - size / 2
        }
        var dX = 0f; var dY = 0f; var sX = 0; var sY = 0
        circle.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> { dX = ev.rawX; dY = ev.rawY; sX = p.x; sY = p.y; true }
                MotionEvent.ACTION_MOVE -> {
                    p.x = (sX + (ev.rawX - dX).toInt()).coerceIn(0, dm.widthPixels - size)
                    p.y = (sY + (ev.rawY - dY).toInt()).coerceIn(0, dm.heightPixels - size)
                    runCatching { wm.updateViewLayout(circle, p) }
                    true
                }
                else -> false
            }
        }
        acTargets.add(circle to p)
        runCatching { wm.addView(circle, p) }
    }

    private fun removeLastAutoClickTarget() {
        if (acTargets.isEmpty()) return
        val (v, _) = acTargets.removeAt(acTargets.lastIndex)
        runCatching { wm.removeView(v) }
    }

    fun hideAutoClickOverlay() {
        AutoClickAccessibilityService.stopClicking()
        acTargets.forEach { (v, _) -> runCatching { wm.removeView(v) } }
        acTargets.clear()
        acControlBar?.let { runCatching { wm.removeView(it) } }
        acControlBar = null
    }

    // ──────────────────────────────────────────────
    // MODERN FLOATING MENU (81 APPS & TOOLS)
    // ──────────────────────────────────────────────
    private data class MenuItem(val id: String, val name: String, val icon: String, val color: String, val cat: String)

    private val builtInCatalog: List<MenuItem> by lazy {
        listOf(
            // Code, Terminal & System Power
            MenuItem("terminal", "Terminal Pro", "💻", "#22C55E", "power"),
            MenuItem("code_studio", "Code Studio", "🛠️", "#38BDF8", "power"),
            MenuItem("plugin_mgr", "Nhập ZIP/APK", "📦", "#F59E0B", "power"),
            MenuItem("auto_clicker", "Auto Clicker", "👆", "#EC4899", "power"),
            MenuItem("file_browser", "Trình duyệt tệp", "📁", "#60A5FA", "power"),
            MenuItem("dev_tools", "Công cụ Dev", "⟨/⟩", "#A78BFA", "power"),
            MenuItem("sys_info", "Thông tin máy", "🤖", "#34D399", "power"),
            MenuItem("launcher", "Trình khởi chạy", "🚀", "#F472B6", "power"),
            MenuItem("apk_inspector", "Kiểm tra APK", "🛡️", "#FB923C", "power"),
            // Web & Video
            MenuItem("youtube", "YouTube", "▶️", "#EF4444", "media"),
            MenuItem("tiktok", "TikTok", "🎵", "#00F2EA", "media"),
            MenuItem("browser", "Trình duyệt", "🌐", "#38BDF8", "media"),
            MenuItem("search", "Tìm kiếm", "🔍", "#60A5FA", "media"),
            MenuItem("music", "Chơi nhạc", "🎶", "#EC4899", "media"),
            MenuItem("video", "Phát video", "🎬", "#F43F5E", "media"),
            MenuItem("image_viewer", "Xem ảnh", "🖼️", "#14B8A6", "media"),
            MenuItem("bookmarks", "Dấu trang", "🔖", "#F472B6", "media"),
            // Core Practical Tools (kept only what's genuinely useful!)
            MenuItem("notes", "Ghi chú", "📝", "#FACC15", "util"),
            MenuItem("lists", "Việc cần làm", "☑️", "#34D399", "util"),
            MenuItem("text_editor", "Sửa văn bản", "📄", "#60A5FA", "util"),
            MenuItem("snippets", "Đoạn văn bản", "📋", "#94A3B8", "util"),
            MenuItem("calculator", "Máy tính", "🧮", "#818CF8", "util"),
            MenuItem("translate", "Dịch ngôn ngữ", "🌍", "#2DD4BF", "util"),
            MenuItem("password_gen", "Tạo mật khẩu", "🔐", "#34D399", "util"),
            MenuItem("unit_converter", "Đổi đơn vị", "📐", "#38BDF8", "util"),
            MenuItem("percentage_calc", "Tính giảm giá %", "🏷️", "#FBBF24", "util"),
            MenuItem("volume", "Âm lượng", "🔊", "#38BDF8", "util"),
            MenuItem("ip_network", "IP & Mạng", "📡", "#38BDF8", "util"),
            MenuItem("speed_test", "Đo tốc độ mạng", "🚀", "#22C55E", "util"),
            MenuItem("flashlight", "Đèn pin", "🔦", "#FDE047", "util"),
            MenuItem("blue_filter", "Lọc ánh sáng", "🌙", "#F59E0B", "util"),
            MenuItem("stopwatch", "Bấm giờ", "⏱️", "#FB923C", "util"),
            MenuItem("countdown", "Đếm ngược", "⏳", "#F59E0B", "util"),
            // v4 Power Suite
            MenuItem("gaming_hud", "FPS/Ping/Tâm", "🎯", "#22C55E", "power"),
            MenuItem("macro_recorder", "Macro/Swipe", "🔁", "#F472B6", "power"),
            MenuItem("split_terminal", "Terminal đôi", "▤", "#4ADE80", "power"),
            MenuItem("process_viewer", "RAM/Tiến trình", "📊", "#38BDF8", "power"),
            MenuItem("net_tools_pro", "Port/LAN/Ping", "🛰️", "#2DD4BF", "util"),
            MenuItem("image_editor", "Cắt/Nén ảnh", "✂️", "#F59E0B", "media"),
            MenuItem("clipboard_mgr", "Lịch sử Copy", "📋", "#A78BFA", "util"),
            MenuItem("downloads_mgr", "Tải xuống", "⬇️", "#60A5FA", "media"),
            MenuItem("layout_presets", "Bộ bố cục", "🧩", "#38BDF8", "power"),
            MenuItem("quick_controls", "ĐK Nhanh", "🎛️", "#FACC15", "util"),
            MenuItem("subnet_calc", "Tính Subnet", "🧮", "#34D399", "util"),
            MenuItem("zip_tool", "Tạo file ZIP", "🗜️", "#F59E0B", "power"),
            MenuItem("settings", "Cài đặt", "⚙️", "#94A3B8", "power")
        )
    }

    private var currentMenuTab = "all"
    private var currentSearch = ""

    private fun toggleMenu(show: Boolean? = null) {
        val wantShow = show ?: (menuView == null)
        if (wantShow) openMenu() else closeMenu()
    }

    fun refreshMenuIfVisible() {
        if (menuView != null) { closeMenu(); openMenu() }
    }

    private fun closeMenu() {
        val v = menuView ?: return
        menuView = null
        v.animate().alpha(0f).scaleX(0.92f).scaleY(0.92f).setDuration(140)
            .withEndAction { runCatching { wm.removeView(v) } }.start()
        scheduleAutoDock()
    }

    private fun openMenu() {
        if (menuView != null) return
        mainHandler.removeCallbacks(autoDockRunnable)
        wakeBubble()

        val dm = screenMetrics()
        val menuW = (dm.widthPixels * 0.92f).toInt().coerceAtMost(dp(430))
        val menuH = (dm.heightPixels * 0.80f).toInt().coerceAtMost(dp(700))

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = getDrawable(R.drawable.bg_menu_card)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            elevation = dp(14).toFloat()
            alpha = 0f
            scaleX = 0.90f
            scaleY = 0.90f
        }

        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(8))
        }
        toolbar.addView(TextView(this).apply {
            text = "FloatBox Pro (${builtInCatalog.size})"
            setTextColor(Color.parseColor("#38BDF8"))
            textSize = 14.5f
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })

        fun toolBtn(label: String, bgHex: String = "#1E293B", onClick: () -> Unit): TextView =
            TextView(this).apply {
                text = label
                setTextColor(Color.WHITE)
                textSize = 13f
                gravity = Gravity.CENTER
                background = GradientDrawable().apply {
                    setColor(Color.parseColor(bgHex))
                    cornerRadius = dp(8).toFloat()
                }
                layoutParams = LinearLayout.LayoutParams(dp(32), dp(30)).apply { marginStart = dp(5) }
                setOnClickListener { onClick() }
            }

        toolbar.addView(toolBtn("📥", "#0369A1") {
            closeMenu()
            startActivity(Intent(this, FileOpenerActivity::class.java).apply {
                putExtra(FileOpenerActivity.EXTRA_MODE, FileOpenerActivity.MODE_IMPORT_ANY)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        })
        toolbar.addView(toolBtn("━") {
            windows.values.forEach { setWindowMinimized(it, true) }
            closeMenu()
        })
        toolbar.addView(toolBtn("🗑", "#7F1D1D") {
            closeAllWindows()
            closeMenu()
        })
        toolbar.addView(toolBtn("⚙") {
            closeMenu()
            openAppWindow("settings", "Cài đặt FloatBox")
        })
        toolbar.addView(toolBtn("✕", "#334155") { closeMenu() })
        card.addView(toolbar)

        val searchBox = EditText(this).apply {
            hint = "Tìm trong ${builtInCatalog.size}+ công cụ, game, terminal..."
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.WHITE)
            textSize = 13f
            setSingleLine(true)
            setText(currentSearch)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        searchBox.setOnClickListener { forceShowKeyboard(it) }
        card.addView(searchBox)

        val tabsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        val gridContainer = GridLayout(this).apply {
            columnCount = 4
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            addView(gridContainer)
        }

        val tabDefs = listOf(
            "all" to "Tất cả",
            "power" to "Code",
            "util" to "Tiện ích",
            "active" to "Mở (${windows.size})",
            "custom" to "Plugin"
        )
        val tabViews = mutableListOf<Pair<String, TextView>>()

        fun populateGrid() {
            gridContainer.removeAllViews()
            tabViews.forEach { (k, tv) ->
                val active = k == currentMenuTab
                tv.setTextColor(if (active) Color.parseColor("#0B1120") else Color.parseColor("#CBD5E1"))
                tv.background = GradientDrawable().apply {
                    setColor(if (active) Color.parseColor("#38BDF8") else Color.parseColor("#1E293B"))
                    cornerRadius = dp(7).toFloat()
                }
            }
            val q = currentSearch.trim().lowercase()
            val itemsToShow: List<MenuItem> = when (currentMenuTab) {
                "active" -> windows.values.map {
                    MenuItem("win:${it.id}", it.title, if (it.isMinimized) "🔹" else "🪟", "#38BDF8", "active")
                }
                "custom" -> {
                    val custom = AppletStore.listApplets(this).map {
                        MenuItem("custom:${it.id}", it.name, it.icon, it.color, "custom")
                    }
                    listOf(
                        MenuItem("code_studio", "+ Code App", "🛠️", "#38BDF8", "custom"),
                        MenuItem("plugin_mgr", "+ Nhập ZIP", "📦", "#F59E0B", "custom")
                    ) + custom
                }
                "all" -> {
                    val custom = AppletStore.listApplets(this).map {
                        MenuItem("custom:${it.id}", it.name, it.icon, it.color, "custom")
                    }
                    builtInCatalog + custom
                }
                else -> builtInCatalog.filter { it.cat == currentMenuTab }
            }.filter { q.isEmpty() || it.name.lowercase().contains(q) || it.id.lowercase().contains(q) }

            val cellW = (menuW - dp(24)) / 4
            for (item in itemsToShow) {
                val cell = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER_HORIZONTAL
                    setPadding(dp(3), dp(7), dp(3), dp(7))
                    layoutParams = GridLayout.LayoutParams().apply {
                        width = cellW
                        height = ViewGroup.LayoutParams.WRAP_CONTENT
                    }
                    setOnClickListener {
                        closeMenu()
                        if (item.id.startsWith("win:")) {
                            windows[item.id.removePrefix("win:")]?.let { w ->
                                setWindowMinimized(w, false)
                                bringToFront(w)
                            }
                        } else {
                            openAppWindow(item.id, item.name)
                        }
                    }
                }
                cell.addView(TextView(this).apply {
                    text = item.icon
                    textSize = 19f
                    gravity = Gravity.CENTER
                    setTextColor(Color.WHITE)
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        val c = runCatching { Color.parseColor(item.color) }.getOrDefault(Color.parseColor("#38BDF8"))
                        setColor(Color.argb(46, Color.red(c), Color.green(c), Color.blue(c)))
                        setStroke(dp(1), Color.argb(145, Color.red(c), Color.green(c), Color.blue(c)))
                    }
                    layoutParams = LinearLayout.LayoutParams(dp(42), dp(42))
                })
                cell.addView(TextView(this).apply {
                    text = item.name
                    textSize = 10f
                    setTextColor(Color.parseColor("#E2E8F0"))
                    gravity = Gravity.CENTER
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(3) }
                })
                gridContainer.addView(cell)
            }
            if (itemsToShow.isEmpty()) {
                gridContainer.addView(TextView(this).apply {
                    text = if (currentMenuTab == "active") "Chưa có cửa sổ nào đang mở" else "Không tìm thấy ứng dụng"
                    setTextColor(Color.parseColor("#94A3B8"))
                    textSize = 13f
                    gravity = Gravity.CENTER
                    setPadding(dp(16), dp(36), dp(16), dp(36))
                    layoutParams = GridLayout.LayoutParams().apply {
                        columnSpec = GridLayout.spec(0, 4)
                        width = menuW - dp(24)
                    }
                })
            }
        }

        tabDefs.forEach { (key, label) ->
            val tv = TextView(this).apply {
                text = label
                textSize = 10f
                gravity = Gravity.CENTER
                setPadding(dp(3), dp(6), dp(3), dp(6))
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(3) }
                setOnClickListener { currentMenuTab = key; populateGrid() }
            }
            tabViews.add(key to tv)
            tabsRow.addView(tv)
        }
        card.addView(tabsRow)
        card.addView(scroll)

        searchBox.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                currentSearch = s?.toString() ?: ""
                populateGrid()
            }
            override fun afterTextChanged(s: Editable?) {}
        })
        populateGrid()

        val params = WindowManager.LayoutParams(
            menuW, menuH, overlayType(),
            WindowManager.LayoutParams.FLAG_DIM_BEHIND or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.CENTER
            dimAmount = 0.45f
            softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
        }
        menuView = card
        runCatching { wm.addView(card, params) }
        card.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(210)
            .setInterpolator(DecelerateInterpolator()).start()
    }

    // ──────────────────────────────────────────────
    // FLOATING MULTI-WINDOW ENGINE (SLIM + KEYBOARD + FULLSCREEN + ☰ DROPDOWN)
    // ──────────────────────────────────────────────
    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    fun openAppWindow(appId: String, title: String) {
        val dm = screenMetrics()
        val winId = UUID.randomUUID().toString().take(8)
        val offset = (windows.size % 5) * dp(16)

        val savedW = prefs().getInt("win_w_$appId", 0)
        val savedH = prefs().getInt("win_h_$appId", 0)
        val savedX = prefs().getInt("win_x_$appId", Int.MIN_VALUE)
        val savedY = prefs().getInt("win_y_$appId", Int.MIN_VALUE)

        val initW = if (savedW > dp(160)) savedW else (dm.widthPixels * 0.84f).toInt().coerceIn(dp(250), dp(430))
        val initH = if (savedH > dp(150)) savedH else (dm.heightPixels * 0.48f).toInt().coerceIn(dp(240), dp(580))

        val isDirectWeb = appId == "youtube" || appId == "tiktok" || appId == "browser"

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = getDrawable(R.drawable.bg_window)
            alpha = 0f
            scaleX = 0.88f
            scaleY = 0.88f
            elevation = dp(8).toFloat()
            clipToOutline = true
        }

        // Slim 30dp Header
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = getDrawable(R.drawable.bg_window_header)
            setPadding(dp(8), 0, dp(4), 0)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(30))
        }

        val menuBtn = TextView(this).apply {
            text = "☰"
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 15f
            setPadding(dp(4), dp(2), dp(8), dp(2))
        }
        val titleTv = TextView(this).apply {
            text = title
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        fun hdrBtn(symbol: String, colorHex: String = "#CBD5E1", onClick: () -> Unit): TextView =
            TextView(this).apply {
                text = symbol
                setTextColor(Color.parseColor(colorHex))
                textSize = 13f
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(dp(26), dp(26))
                setOnClickListener { onClick() }
            }

        // Native top-level URL toolbar for Browser (fixes ERR_BLOCKED_BY_RESPONSE!)
        val webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(if (appId == "terminal") Color.BLACK else Color.parseColor("#0F172A"))
            isFocusable = true
            isFocusableInTouchMode = true
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                allowFileAccess = true
                allowContentAccess = true
                mediaPlaybackRequiresUserGesture = false
                loadWithOverviewMode = true
                useWideViewPort = true
                javaScriptCanOpenWindowsAutomatically = true
                builtInZoomControls = false
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                userAgentString = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view != null && callback != null) showVideoInsideWindow(winId, view, callback)
                }
                override fun onHideCustomView() {
                    exitFullscreen()
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: android.webkit.WebResourceRequest?): Boolean {
                    val uri = request?.url ?: return false
                    val scheme = uri.scheme?.lowercase() ?: ""
                    if (scheme == "http" || scheme == "https" || scheme == "file" || scheme == "about" || scheme == "data" || scheme == "blob") {
                        return false
                    }
                    // Block TikTok/YouTube app deep-links (snssdk1180://, intent://, tiktok://, etc.)
                    return true
                }
                @Deprecated("Deprecated in Java")
                override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                    val u = url?.lowercase() ?: return false
                    if (u.startsWith("http://") || u.startsWith("https://") || u.startsWith("file://") || u.startsWith("about:") || u.startsWith("data:") || u.startsWith("blob:")) {
                        return false
                    }
                    return true
                }
                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                    if (AppletStore.loadKV(this@FloatingWindowService, "adblock_on") == "1") {
                        val h = request?.url?.host?.lowercase() ?: ""
                        if (h.contains("doubleclick.net") || h.contains("googlesyndication.com") || h.contains("adservice.google") || h.contains("popads.net") || h.contains("taboola.com")) {
                            return WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))
                        }
                    }
                    return super.shouldInterceptRequest(view, request)
                }
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    // Auto-trigger native soft keyboard when ANY input/textarea/search box is focused inside overlay WebView
                    view?.evaluateJavascript(
                        "(function(){if(window.__fbKbHook)return;window.__fbKbHook=true;document.addEventListener('focusin',function(e){var t=e.target;if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.isContentEditable||t.getAttribute('role')==='textbox'||t.getAttribute('role')==='combobox')){if(window.FloatBox&&window.FloatBox.showKeyboard){window.FloatBox.showKeyboard();}}},true);document.addEventListener('click',function(e){var t=e.target;if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.isContentEditable)){if(window.FloatBox&&window.FloatBox.showKeyboard){window.FloatBox.showKeyboard();}}},true);})();",
                        null
                    )
                    // Keep YouTube/TikTok playing even when window is minimized
                    if (appId == "youtube" || appId == "tiktok") {
                        view?.evaluateJavascript(
                            "(function(){try{Object.defineProperty(document,'hidden',{get:()=>false});Object.defineProperty(document,'visibilityState',{get:()=>'visible'});}catch(e){}})();",
                            null
                        )
                    }
                }
            }
            setDownloadListener { url, _, _, _, contentLength ->
                runCatching {
                    val arr = JSONArray(AppletStore.loadKV(this@FloatingWindowService, "downloads_log").ifBlank { "[]" })
                    val next = JSONArray()
                    next.put(JSONObject().put("url", url).put("size", contentLength).put("ts", System.currentTimeMillis()))
                    for (i in 0 until arr.length().coerceAtMost(29)) next.put(arr.getJSONObject(i))
                    AppletStore.saveKV(this@FloatingWindowService, "downloads_log", next.toString())
                    Toast.makeText(this@FloatingWindowService, "Đã thêm vào Quản lý tải xuống!", Toast.LENGTH_SHORT).show()
                }
            }
            addJavascriptInterface(FloatingBridge(this@FloatingWindowService, this@FloatingWindowService, winId), "FloatBox")
        }

        // Ensure soft keyboard always opens reliably on Samsung/Android overlay tap!
        webView.setOnTouchListener { v, ev ->
            if (ev.action == MotionEvent.ACTION_DOWN || ev.action == MotionEvent.ACTION_UP) {
                if (!v.hasFocus()) v.requestFocusFromTouch()
            }
            false
        }

        var urlBar: LinearLayout? = null
        if (isDirectWeb) {
            val bar = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(Color.parseColor("#0B1120"))
                setPadding(dp(4), dp(3), dp(4), dp(3))
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(34))
            }
            val urlEdit = EditText(this).apply {
                hint = "URL hoặc tìm kiếm..."
                setHintTextColor(Color.parseColor("#64748B"))
                setTextColor(Color.WHITE)
                textSize = 11.5f
                setSingleLine(true)
                imeOptions = EditorInfo.IME_ACTION_GO
                setPadding(dp(8), dp(2), dp(8), dp(2))
                background = GradientDrawable().apply {
                    setColor(Color.parseColor("#1E293B"))
                    cornerRadius = dp(6).toFloat()
                }
                layoutParams = LinearLayout.LayoutParams(0, dp(26), 1f).apply {
                    marginStart = dp(3)
                    marginEnd = dp(3)
                }
                setText(
                    when (appId) {
                        "youtube" -> "https://m.youtube.com"
                        "tiktok" -> "https://www.tiktok.com"
                        else -> "https://www.google.com"
                    }
                )
            }
            fun loadInput(raw: String) {
                val t = raw.trim()
                if (t.isEmpty()) return
                val u = when {
                    t.startsWith("http://") || t.startsWith("https://") -> t
                    t.contains(".") && !t.contains(" ") -> "https://$t"
                    else -> "https://www.google.com/search?q=" + android.net.Uri.encode(t)
                }
                urlEdit.setText(u)
                webView.loadUrl(u)
                val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
                imm?.hideSoftInputFromWindow(urlEdit.windowToken, 0)
            }
            urlEdit.setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                    loadInput(urlEdit.text.toString()); true
                } else false
            }
            urlEdit.setOnClickListener {
                forceShowKeyboard(it)
            }
            bar.addView(hdrBtn("←") { if (webView.canGoBack()) webView.goBack() })
            bar.addView(hdrBtn("↻") { webView.reload() })
            bar.addView(urlEdit)
            bar.addView(hdrBtn("Đi", "#38BDF8") { loadInput(urlEdit.text.toString()) })
            bar.addView(hdrBtn("↗") {
                runCatching {
                    val i = Intent(Intent.ACTION_VIEW, android.net.Uri.parse(webView.url ?: urlEdit.text.toString()))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(i)
                }
            })
            if (appId == "browser") urlBar = bar
        }

        val bodyFrame = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            setBackgroundColor(if (appId == "terminal") Color.BLACK else Color.parseColor("#0F172A"))
        }
        bodyFrame.addView(webView)

        val resizeHandle = ImageView(this).apply {
            setImageResource(R.drawable.ic_resize_handle)
            setPadding(dp(2), dp(2), dp(2), dp(2))
            layoutParams = FrameLayout.LayoutParams(dp(20), dp(20), Gravity.BOTTOM or Gravity.END)
        }
        bodyFrame.addView(resizeHandle)

        // Tiny pill shown only when Frameless mode is active so user can always restore header!
        val framelessPill = TextView(this).apply {
            text = "☰"
            setTextColor(Color.WHITE)
            textSize = 12f
            gravity = Gravity.CENTER
            visibility = View.GONE
            background = GradientDrawable().apply {
                setColor(Color.argb(150, 15, 23, 42))
                cornerRadius = dp(12).toFloat()
            }
            layoutParams = FrameLayout.LayoutParams(dp(26), dp(22), Gravity.TOP or Gravity.START).apply {
                topMargin = dp(4)
                marginStart = dp(4)
            }
        }
        bodyFrame.addView(framelessPill)

        val params = WindowManager.LayoutParams(
            initW, initH, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = if (savedX != Int.MIN_VALUE) savedX.coerceIn(0, dm.widthPixels - dp(80)) else ((dm.widthPixels - initW) / 2 + offset - dp(16)).coerceIn(dp(4), dm.widthPixels - initW)
            y = if (savedY != Int.MIN_VALUE) savedY.coerceIn(dp(20), dm.heightPixels - dp(80)) else ((dm.heightPixels - initH) / 3 + offset).coerceIn(dp(34), dm.heightPixels - initH - dp(24))
            softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN or WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
        }

        val win = FloatWin(winId, appId, title, root, header, urlBar, bodyFrame, framelessPill, resizeHandle, params, webView)

        menuBtn.setOnClickListener { toggleWindowDropdown(win) }
        framelessPill.setOnClickListener { toggleWindowDropdown(win) }

        header.addView(menuBtn)
        header.addView(titleTv)
        header.addView(hdrBtn("⌨") { forceShowKeyboardForWindow(win.id) })
        header.addView(hdrBtn("—") { setWindowMinimized(win, !win.isMinimized) })
        header.addView(hdrBtn("▢") { toggleMaximize(win) })
        header.addView(hdrBtn("✕", "#F87171") { requestCloseWindow(win) })

        root.addView(header)
        urlBar?.let { root.addView(it) }
        root.addView(bodyFrame)

        // Drag header to move
        var dX = 0f; var dY = 0f; var sX = 0; var sY = 0
        header.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dismissDropdown(win)
                    bringToFront(win)
                    dX = ev.rawX; dY = ev.rawY; sX = params.x; sY = params.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!win.isMaximized) {
                        params.x = (sX + (ev.rawX - dX).toInt()).coerceIn(-params.width + dp(56), dm.widthPixels - dp(56))
                        params.y = (sY + (ev.rawY - dY).toInt()).coerceIn(dp(18), dm.heightPixels - dp(40))
                        runCatching { wm.updateViewLayout(root, params) }
                    }
                    true
                }
                else -> false
            }
        }

        // Resize corner
        var rX = 0f; var rY = 0f; var sW = 0; var sH = 0
        resizeHandle.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dismissDropdown(win)
                    bringToFront(win)
                    rX = ev.rawX; rY = ev.rawY; sW = params.width; sH = params.height
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!win.isMaximized && !win.isMinimized) {
                        params.width = (sW + (ev.rawX - rX).toInt()).coerceIn(dp(180), dm.widthPixels - dp(4))
                        params.height = (sH + (ev.rawY - rY).toInt()).coerceIn(dp(120), dm.heightPixels - dp(36))
                        runCatching { wm.updateViewLayout(root, params) }
                    }
                    true
                }
                else -> false
            }
        }

        // Load content DIRECTLY (no iframes for YouTube, TikTok, or Browser!)
        when {
            appId == "youtube" -> webView.loadUrl("https://m.youtube.com")
            appId == "tiktok" -> webView.loadUrl("https://www.tiktok.com")
            appId == "browser" -> webView.loadUrl("https://www.google.com")
            appId.startsWith("custom:") -> {
                val cid = appId.removePrefix("custom:")
                val html = AppletStore.getApplet(this, cid)?.html ?: "<h3>Không tìm thấy plugin</h3>"
                webView.loadDataWithBaseURL("https://floatbox.local/", html, "text/html", "UTF-8", null)
            }
            else -> webView.loadUrl("file:///android_asset/apps/index.html?app=$appId")
        }

        windows[winId] = win
        runCatching { wm.addView(root, params) }
        val targetAlpha = AppletStore.getWindowAlpha(this)
        root.animate().alpha(targetAlpha).scaleX(1f).scaleY(1f).setDuration(220)
            .setInterpolator(DecelerateInterpolator()).start()
    }

    // ──────────────────────────────────────────────
    // EXACT ☰ DROPDOWN SETTINGS MENU (from 1000048375.jpg)
    // ──────────────────────────────────────────────
    private fun dismissDropdown(win: FloatWin) {
        win.dropdown?.let { d ->
            win.dropdown = null
            d.animate().alpha(0f).setDuration(120).withEndAction { runCatching { wm.removeView(d) } }.start()
        }
    }

    private fun toggleWindowDropdown(win: FloatWin) {
        if (win.dropdown != null) { dismissDropdown(win); return }

        val dm = screenMetrics()
        val drop = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(4), dp(6), dp(4), dp(6))
            elevation = dp(16).toFloat()
            alpha = 0f
            scaleY = 0.9f
            pivotY = 0f
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#F5E2F1FD"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#93C5FD"))
            }
        }

        fun addItem(icon: String, label: String, onClick: () -> Unit) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(7), dp(12), dp(7))
                setOnClickListener {
                    dismissDropdown(win)
                    onClick()
                }
            }
            row.addView(TextView(this).apply {
                text = icon
                textSize = 13f
                setTextColor(Color.parseColor("#0284C7"))
                layoutParams = LinearLayout.LayoutParams(dp(24), ViewGroup.LayoutParams.WRAP_CONTENT)
            })
            row.addView(TextView(this).apply {
                text = label
                textSize = 12.5f
                setTextColor(Color.parseColor("#0F172A"))
                typeface = Typeface.DEFAULT_BOLD
            })
            drop.addView(row)
        }

        addItem(if (win.confirmClose) "☑" else "☐", "Xác nhận xóa") { win.confirmClose = !win.confirmClose }
        addItem(if (win.isFrameless) "☑" else "☐", "Không có khung") {
            win.isFrameless = !win.isFrameless
            win.isMinimalFrame = false
            applyFrameStyle(win)
        }
        addItem(if (win.isMinimalFrame) "☑" else "☐", "Khung tối thiểu") {
            win.isMinimalFrame = !win.isMinimalFrame
            win.isFrameless = false
            applyFrameStyle(win)
        }
        addItem("↓", "Tối thiểu") { setWindowMinimized(win, !win.isMinimized) }
        addItem("↑", "Phóng to") { toggleMaximize(win) }
        addItem("▭", "PiP 16:9 gọn") {
            val dm = screenMetrics()
            win.isMaximized = false
            win.params.width = (dm.widthPixels * 0.72f).toInt()
            win.params.height = (win.params.width * 9f / 16f).toInt() + dp(30)
            runCatching { wm.updateViewLayout(win.root, win.params) }
        }
        addItem("⇡", "Đầu") { bringToFront(win) }
        addItem("⇣", "Cuối") { sendToBack(win) }
        addItem("⬚", "Lưu kích cỡ hiện tại") {
            prefs().edit().putInt("win_w_${win.appId}", win.params.width).putInt("win_h_${win.appId}", win.params.height).apply()
            Toast.makeText(this, "Đã lưu kích cỡ cửa sổ!", Toast.LENGTH_SHORT).show()
        }
        addItem("⊡", "Vị trí lưu") {
            prefs().edit().putInt("win_x_${win.appId}", win.params.x).putInt("win_y_${win.appId}", win.params.y).apply()
            Toast.makeText(this, "Đã lưu vị trí cửa sổ!", Toast.LENGTH_SHORT).show()
        }
        addItem("⊞", "Mở Menu chính") { openMenu() }

        // Opacity slider + Save icon at bottom (matching screenshot)
        val sliderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(4), dp(8), dp(2))
        }
        val seek = SeekBar(this).apply {
            max = 60
            progress = ((win.root.alpha - 0.4f) * 100).toInt().coerceIn(0, 60)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                    win.root.alpha = (0.4f + p / 100f).coerceIn(0.4f, 1f)
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {}
                override fun onStopTrackingTouch(sb: SeekBar?) {}
            })
        }
        val saveAlpha = TextView(this).apply {
            text = "💾"
            textSize = 15f
            setPadding(dp(6), 0, dp(4), 0)
            setOnClickListener {
                AppletStore.setWindowAlpha(this@FloatingWindowService, win.root.alpha)
                Toast.makeText(this@FloatingWindowService, "Đã lưu độ mờ ${((win.root.alpha * 100).toInt())}%", Toast.LENGTH_SHORT).show()
                dismissDropdown(win)
            }
        }
        sliderRow.addView(seek)
        sliderRow.addView(saveAlpha)
        drop.addView(sliderRow)

        val dpW = dp(200)
        val dpParams = WindowManager.LayoutParams(
            dpW,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = win.params.x.coerceIn(dp(6), dm.widthPixels - dpW - dp(6))
            y = (win.params.y + (if (win.isFrameless) dp(26) else dp(32))).coerceIn(dp(24), dm.heightPixels - dp(320))
        }

        drop.setOnTouchListener { _, ev ->
            if (ev.action == MotionEvent.ACTION_OUTSIDE) { dismissDropdown(win); true } else false
        }

        win.dropdown = drop
        runCatching { wm.addView(drop, dpParams) }
        drop.animate().alpha(1f).scaleY(1f).setDuration(170).setInterpolator(DecelerateInterpolator()).start()
    }

    private fun applyFrameStyle(win: FloatWin) {
        when {
            win.isFrameless -> {
                win.header.visibility = View.GONE
                win.urlBar?.visibility = View.GONE
                win.framelessPill.visibility = View.VISIBLE
                win.root.background = getDrawable(R.drawable.bg_window_frameless)
            }
            win.isMinimalFrame -> {
                win.header.visibility = View.VISIBLE
                win.header.layoutParams.height = dp(22)
                win.urlBar?.visibility = View.GONE
                win.framelessPill.visibility = View.GONE
                win.root.background = getDrawable(R.drawable.bg_window)
            }
            else -> {
                win.header.visibility = View.VISIBLE
                win.header.layoutParams.height = dp(30)
                win.urlBar?.visibility = View.VISIBLE
                win.framelessPill.visibility = View.GONE
                win.root.background = getDrawable(R.drawable.bg_window)
            }
        }
        win.header.requestLayout()
        runCatching { wm.updateViewLayout(win.root, win.params) }
    }

    private fun requestCloseWindow(win: FloatWin) {
        if (!win.confirmClose) {
            closeWindowById(win.id)
            return
        }
        Toast.makeText(this, "Nhấn ✕ lần nữa để đóng '${win.title}'", Toast.LENGTH_SHORT).show()
        win.confirmClose = false
    }

    // Keep YouTube/TikTok audio & video ALIVE when minimized (don't use View.GONE!)
    private fun setWindowMinimized(win: FloatWin, min: Boolean) {
        dismissDropdown(win)
        win.isMinimized = min
        if (min) {
            win.savedH = win.params.height
            win.urlBar?.visibility = View.GONE
            win.resizeHandle.visibility = View.GONE
            win.params.height = dp(32)
            win.bodyContainer.alpha = 0f
        } else {
            if (!win.isFrameless && !win.isMinimalFrame) win.urlBar?.visibility = View.VISIBLE
            win.resizeHandle.visibility = View.VISIBLE
            win.bodyContainer.alpha = 1f
            win.params.height = if (win.savedH > dp(100)) win.savedH else dp(320)
        }
        runCatching { wm.updateViewLayout(win.root, win.params) }
    }

    private fun toggleMaximize(win: FloatWin) {
        dismissDropdown(win)
        val dm = screenMetrics()
        if (!win.isMaximized) {
            win.savedX = win.params.x; win.savedY = win.params.y
            win.savedW = win.params.width; win.savedH = win.params.height
            win.params.x = 0; win.params.y = dp(24)
            win.params.width = dm.widthPixels
            win.params.height = dm.heightPixels - dp(68)
            win.isMaximized = true
            win.isMinimized = false
            win.bodyContainer.alpha = 1f
            win.resizeHandle.visibility = View.VISIBLE
        } else {
            win.params.x = win.savedX; win.params.y = win.savedY
            win.params.width = win.savedW; win.params.height = win.savedH
            win.isMaximized = false
        }
        runCatching { wm.updateViewLayout(win.root, win.params) }
    }

    private fun bringToFront(win: FloatWin) {
        if (windows.size <= 1) return
        if (windows.keys.lastOrNull() == win.id) return
        runCatching {
            wm.removeView(win.root)
            wm.addView(win.root, win.params)
            windows.remove(win.id)
            windows[win.id] = win
        }
    }

    private fun sendToBack(win: FloatWin) {
        if (windows.size <= 1) return
        val others = windows.values.filter { it.id != win.id }
        others.forEach { o ->
            runCatching {
                wm.removeView(o.root)
                wm.addView(o.root, o.params)
            }
        }
    }

    fun forceShowKeyboardForWindow(winId: String) {
        val win = windows[winId] ?: return
        ensureWindowFocusable(win)
        val target = if (win.root.findFocus() != null) win.root.findFocus() else win.webView
        forceShowKeyboard(target)
    }

    fun hideKeyboardForWindow(winId: String) {
        val win = windows[winId] ?: return
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        imm.hideSoftInputFromWindow(win.root.windowToken, 0)
    }

    private fun ensureWindowFocusable(win: FloatWin) {
        val oldFlags = win.params.flags
        val newFlags = (oldFlags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
            and WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM.inv()) or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        if (oldFlags != newFlags) {
            win.params.flags = newFlags
            runCatching { wm.updateViewLayout(win.root, win.params) }
        }
    }

    private fun forceShowKeyboard(target: View) {
        target.isFocusable = true
        target.isFocusableInTouchMode = true
        target.postDelayed({
            target.requestFocusFromTouch()
            target.requestFocus()
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return@postDelayed
            @Suppress("DEPRECATION")
            val shown = imm.showSoftInput(target, InputMethodManager.SHOW_FORCED)
            if (!shown) {
                @Suppress("DEPRECATION")
                imm.toggleSoftInput(InputMethodManager.SHOW_FORCED, InputMethodManager.HIDE_IMPLICIT_ONLY)
            }
        }, 70)
    }

    private fun registerClipboardListener() {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        val listener = ClipboardManager.OnPrimaryClipChangedListener {
            val txt = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim() ?: return@OnPrimaryClipChangedListener
            if (txt.isEmpty()) return@OnPrimaryClipChangedListener
            runCatching {
                val raw = AppletStore.loadKV(this, "clipboard_history").ifBlank { "[]" }
                val arr = JSONArray(raw)
                val next = JSONArray()
                next.put(JSONObject().put("text", txt.take(2000)).put("ts", System.currentTimeMillis()).put("pinned", false))
                for (i in 0 until arr.length().coerceAtMost(99)) {
                    val o = arr.getJSONObject(i)
                    if (o.optString("text") != txt) next.put(o)
                }
                AppletStore.saveKV(this, "clipboard_history", next.toString())
            }
        }
        clipListener = listener
        cm.addPrimaryClipChangedListener(listener)
    }

    fun setCrosshair(show: Boolean, colorHex: String, sizeDp: Int) {
        crosshairView?.let { runCatching { wm.removeView(it) } }
        crosshairView = null
        if (!show) return
        val s = dp(sizeDp.coerceIn(16, 80))
        val col = runCatching { Color.parseColor(colorHex) }.getOrDefault(Color.parseColor("#22C55E"))
        val v = FrameLayout(this).apply {
            addView(View(this@FloatingWindowService).apply { setBackgroundColor(col) }, FrameLayout.LayoutParams(s, dp(2), Gravity.CENTER))
            addView(View(this@FloatingWindowService).apply { setBackgroundColor(col) }, FrameLayout.LayoutParams(dp(2), s, Gravity.CENTER))
            addView(View(this@FloatingWindowService).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(col) }
            }, FrameLayout.LayoutParams(dp(4), dp(4), Gravity.CENTER))
        }
        val p = WindowManager.LayoutParams(
            s, s, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.CENTER }
        crosshairView = v
        runCatching { wm.addView(v, p) }
    }

    fun setKeepScreenOn(on: Boolean) {
        keepOnView?.let { runCatching { wm.removeView(it) } }
        keepOnView = null
        if (!on) return
        val v = View(this)
        val p = WindowManager.LayoutParams(
            1, 1, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP or Gravity.START }
        keepOnView = v
        runCatching { wm.addView(v, p) }
    }

    fun setNetSpeedPill(show: Boolean) {
        netPillRunnable?.let { mainHandler.removeCallbacks(it) }
        netPillRunnable = null
        netPillView?.let { runCatching { wm.removeView(it) } }
        netPillView = null
        if (!show) return
        val tv = TextView(this).apply {
            text = "↓0 ↑0 KB/s"
            setTextColor(Color.parseColor("#4ADE80"))
            textSize = 10f
            typeface = Typeface.MONOSPACE
            setPadding(dp(7), dp(3), dp(7), dp(3))
            background = GradientDrawable().apply { setColor(Color.argb(190, 2, 6, 23)); cornerRadius = dp(10).toFloat() }
        }
        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP or Gravity.END; x = dp(10); y = dp(38) }
        netPillView = tv
        runCatching { wm.addView(tv, p) }
        var lastRx = TrafficStats.getTotalRxBytes()
        var lastTx = TrafficStats.getTotalTxBytes()
        val r = object : Runnable {
            override fun run() {
                if (netPillView == null) return
                val rx = TrafficStats.getTotalRxBytes()
                val tx = TrafficStats.getTotalTxBytes()
                val rxK = ((rx - lastRx) / 1024).coerceAtLeast(0)
                val txK = ((tx - lastTx) / 1024).coerceAtLeast(0)
                lastRx = rx; lastTx = tx
                tv.text = "↓${rxK} ↑${txK} KB/s"
                mainHandler.postDelayed(this, 1000L)
            }
        }
        netPillRunnable = r
        mainHandler.postDelayed(r, 1000L)
    }

    fun setFpsPingPill(show: Boolean) {
        fpsRunning = false
        fpsPillView?.let { runCatching { wm.removeView(it) } }
        fpsPillView = null
        if (!show) return
        val tv = TextView(this).apply {
            text = "60 FPS"
            setTextColor(Color.parseColor("#38BDF8"))
            textSize = 10f
            typeface = Typeface.MONOSPACE
            setPadding(dp(7), dp(3), dp(7), dp(3))
            background = GradientDrawable().apply { setColor(Color.argb(190, 2, 6, 23)); cornerRadius = dp(10).toFloat() }
        }
        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP or Gravity.START; x = dp(10); y = dp(38) }
        fpsPillView = tv
        fpsRunning = true
        runCatching { wm.addView(tv, p) }
        var frames = 0
        var lastTs = System.nanoTime()
        val cb = object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (!fpsRunning || fpsPillView == null) return
                frames++
                val diff = frameTimeNanos - lastTs
                if (diff >= 1_000_000_000L) {
                    tv.text = "$frames FPS"
                    frames = 0
                    lastTs = frameTimeNanos
                }
                Choreographer.getInstance().postFrameCallback(this)
            }
        }
        Choreographer.getInstance().postFrameCallback(cb)
    }

    @SuppressLint("ClickableViewAccessibility")
    fun setEdgeGesture(show: Boolean) {
        edgeGestureView?.let { runCatching { wm.removeView(it) } }
        edgeGestureView = null
        if (!show) return
        val v = View(this).apply {
            background = GradientDrawable().apply { setColor(Color.argb(90, 56, 189, 248)); cornerRadius = dp(4).toFloat() }
        }
        val p = WindowManager.LayoutParams(
            dp(8), dp(110), overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.CENTER_VERTICAL or Gravity.END }
        var dX = 0f
        v.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> { dX = ev.rawX; true }
                MotionEvent.ACTION_MOVE -> {
                    if (dX - ev.rawX > dp(24)) { dX = 9999f; openMenu() }
                    true
                }
                else -> false
            }
        }
        edgeGestureView = v
        runCatching { wm.addView(v, p) }
    }

    fun closeWindowById(winId: String) {
        val win = windows.remove(winId) ?: return
        dismissDropdown(win)
        win.root.animate().alpha(0f).scaleX(0.86f).scaleY(0.86f).setDuration(150).withEndAction {
            runCatching { win.webView.destroy() }
            runCatching { wm.removeView(win.root) }
        }.start()
    }

    private fun closeAllWindows() {
        windows.keys.toList().forEach { closeWindowById(it) }
    }
}
