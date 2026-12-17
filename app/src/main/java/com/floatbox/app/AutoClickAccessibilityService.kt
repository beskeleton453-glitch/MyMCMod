package com.floatbox.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent

data class ClickPoint(val x: Float, val y: Float)
data class MacroStep(val type: String, val x1: Float, val y1: Float, val x2: Float = 0f, val y2: Float = 0f, val durationMs: Long = 25L, val delayAfterMs: Long = 200L)

class AutoClickAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile var instance: AutoClickAccessibilityService? = null
        @Volatile var isRunningAutoClick = false
        private val handler = Handler(Looper.getMainLooper())
        private var clickRunnable: Runnable? = null

        fun startMultiClicking(points: List<ClickPoint>, intervalMs: Long, repeatCycles: Int) {
            stopClicking()
            val svc = instance ?: return
            if (points.isEmpty()) return
            isRunningAutoClick = true
            var idx = 0
            var cycles = 0
            val delay = intervalMs.coerceAtLeast(35L)
            val r = object : Runnable {
                override fun run() {
                    if (!isRunningAutoClick) return
                    val pt = points[idx]
                    svc.performTap(pt.x, pt.y)
                    idx++
                    if (idx >= points.size) {
                        idx = 0
                        cycles++
                        if (repeatCycles > 0 && cycles >= repeatCycles) {
                            stopClicking(); return
                        }
                    }
                    handler.postDelayed(this, delay)
                }
            }
            clickRunnable = r
            handler.post(r)
        }

        fun startAutoSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long, intervalMs: Long, count: Int) {
            stopClicking()
            val svc = instance ?: return
            isRunningAutoClick = true
            var done = 0
            val delay = intervalMs.coerceAtLeast(250L)
            val r = object : Runnable {
                override fun run() {
                    if (!isRunningAutoClick) return
                    svc.performSwipe(x1, y1, x2, y2, durationMs.coerceIn(120L, 1200L))
                    done++
                    if (count > 0 && done >= count) { stopClicking(); return }
                    handler.postDelayed(this, delay)
                }
            }
            clickRunnable = r
            handler.post(r)
        }

        fun playMacro(steps: List<MacroStep>, repeat: Boolean) {
            stopClicking()
            val svc = instance ?: return
            if (steps.isEmpty()) return
            isRunningAutoClick = true
            var idx = 0
            val r = object : Runnable {
                override fun run() {
                    if (!isRunningAutoClick) return
                    val s = steps[idx]
                    if (s.type == "swipe") svc.performSwipe(s.x1, s.y1, s.x2, s.y2, s.durationMs.coerceIn(80L, 1500L))
                    else svc.performTap(s.x1, s.y1)
                    idx++
                    if (idx >= steps.size) {
                        if (repeat) idx = 0 else { stopClicking(); return }
                    }
                    handler.postDelayed(this, s.delayAfterMs.coerceAtLeast(50L))
                }
            }
            clickRunnable = r
            handler.post(r)
        }

        fun startClicking(x: Float, y: Float, intervalMs: Long, count: Int) {
            startMultiClicking(listOf(ClickPoint(x, y)), intervalMs, count)
        }

        fun stopClicking() {
            isRunningAutoClick = false
            clickRunnable?.let { handler.removeCallbacks(it) }
            clickRunnable = null
        }

        fun triggerScreenshot(): Boolean {
            val svc = instance ?: return false
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                svc.performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT)
            } else false
        }
    }

    override fun onServiceConnected() { super.onServiceConnected(); instance = this }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() { stopClicking() }
    override fun onDestroy() { stopClicking(); instance = null; super.onDestroy() }

    fun performTap(x: Float, y: Float) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 22)
        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    fun performSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
        val path = Path().apply { moveTo(x1, y1); lineTo(x2, y2) }
        val stroke = GestureDescription.StrokeDescription(path, 0, durationMs)
        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }
}
