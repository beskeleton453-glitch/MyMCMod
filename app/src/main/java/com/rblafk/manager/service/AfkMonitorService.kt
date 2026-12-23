package com.rblafk.manager.service

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.rblafk.manager.data.AccountStore
import com.rblafk.manager.net.RobloxApi
import com.rblafk.manager.ui.MainActivity
import com.rblafk.manager.util.GameLauncher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class AfkMonitorService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var monitorJob: Job? = null
    private lateinit var store: AccountStore

    override fun onCreate() {
        super.onCreate()
        store = AccountStore(applicationContext)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        startForeground(NOTIFICATION_ID, buildNotification("Đang giám sát siêu nhẹ..."))
        isRunning = true

        if (monitorJob?.isActive != true) {
            monitorJob = serviceScope.launch {
                while (isActive) {
                    runCheckCycle()
                    delay(store.getCheckIntervalSeconds() * 1000L)
                }
            }
        }

        return START_STICKY
    }

    private fun availableRamMb(): Long {
        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return mi.availMem / (1024 * 1024)
    }

    private suspend fun runCheckCycle() {
        val accounts = store.getAccounts()
        val enabled = accounts.filter { it.enabled }
        if (enabled.isEmpty()) {
            updateNotification("Không có acc nào đang bật.")
            return
        }

        val firstCookie = enabled.firstOrNull { it.cookie.isNotBlank() }?.cookie ?: ""
        val userIds = enabled.map { it.userId }.filter { it > 0L }
        val presenceMap = RobloxApi.fetchPresence(userIds, firstCookie)

        val defaultPlace = store.getDefaultPlaceId()
        val autoRejoin = store.isAutoRejoinEnabled()
        val minRamMb = store.getMinFreeRamMb()

        var inGameCount = 0
        var rejoinCount = 0
        var ramSkipped = 0

        val updated = accounts.map { acc ->
            if (!acc.enabled) return@map acc
            val presence = presenceMap[acc.userId]
            if (presence != null) {
                if (presence.presenceType == 2) {
                    inGameCount++
                    acc.copy(lastStatus = presence.statusLabel())
                } else if (autoRejoin) {
                    val freeMb = availableRamMb()
                    if (freeMb >= minRamMb) {
                        GameLauncher.launchAccount(applicationContext, acc, defaultPlace)
                        rejoinCount++
                        delay(5000L)
                        acc.copy(lastStatus = presence.statusLabel())
                    } else {
                        ramSkipped++
                        acc.copy(lastStatus = "Tạm dừng rejoin (RAM trống ${freeMb}MB < ${minRamMb}MB)")
                    }
                } else {
                    acc.copy(lastStatus = presence.statusLabel())
                }
            } else {
                acc.copy(lastStatus = "Cần User ID hợp lệ để check")
            }
        }

        store.saveAccounts(updated)
        sendBroadcast(Intent(ACTION_STATUS_UPDATED).setPackage(packageName))
        val ramNote = if (ramSkipped > 0) " | Hoãn RAM: $ramSkipped" else ""
        updateNotification("Trong game: $inGameCount/${enabled.size} | Rejoin: $rejoinCount$ramNote")
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Giám sát treo Roblox",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Chạy nền siêu nhẹ kiểm tra trạng thái acc Roblox"
                setShowBadge(false)
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pendingOpen = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val stopIntent = Intent(this, AfkMonitorService::class.java).apply { action = ACTION_STOP }
        val pendingStop = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("RBL AFK Lite")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(pendingOpen)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Dừng", pendingStop)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(text))
    }

    override fun onDestroy() {
        isRunning = false
        monitorJob?.cancel()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val CHANNEL_ID = "rbl_afk_monitor"
        const val NOTIFICATION_ID = 1001
        const val ACTION_STOP = "com.rblafk.manager.ACTION_STOP"
        const val ACTION_STATUS_UPDATED = "com.rblafk.manager.ACTION_STATUS_UPDATED"

        @Volatile
        var isRunning: Boolean = false
    }
}
