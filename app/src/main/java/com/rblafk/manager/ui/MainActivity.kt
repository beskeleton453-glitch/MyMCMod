package com.rblafk.manager.ui

import android.Manifest
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.rblafk.manager.data.AccountStore
import com.rblafk.manager.data.RobloxAccount
import com.rblafk.manager.databinding.ActivityMainBinding
import com.rblafk.manager.databinding.DialogAccountBinding
import com.rblafk.manager.net.RobloxApi
import com.rblafk.manager.service.AfkMonitorService
import com.rblafk.manager.util.GameLauncher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var store: AccountStore
    private lateinit var adapter: AccountAdapter
    private var lastTapMs: Long = 0L

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            refreshUi()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        store = AccountStore(applicationContext)
        requestNotificationPermissionIfNeeded()
        setupUi()
        refreshUi()
    }

    override fun onResume() {
        super.onResume()
        val filter = IntentFilter(AfkMonitorService.ACTION_STATUS_UPDATED)
        ContextCompat.registerReceiver(this, statusReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        refreshUi()
    }

    override fun onPause() {
        super.onPause()
        unregisterReceiver(statusReceiver)
    }

    private fun setupUi() {
        binding.etDefaultPlaceId.setText(store.getDefaultPlaceId())
        binding.etIntervalSec.setText(store.getCheckIntervalSeconds().toString())
        binding.etMinRamMb.setText(store.getMinFreeRamMb().toString())
        binding.switchAutoRejoin.isChecked = store.isAutoRejoinEnabled()

        binding.switchAutoRejoin.setOnCheckedChangeListener { _, isChecked ->
            store.setAutoRejoinEnabled(isChecked)
        }

        binding.switchDimMode.setOnCheckedChangeListener { _, isChecked ->
            val attrs = window.attributes
            if (isChecked) {
                attrs.screenBrightness = 0.01f
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                binding.blackoutOverlay.visibility = View.VISIBLE
            } else {
                attrs.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                binding.blackoutOverlay.visibility = View.GONE
            }
            window.attributes = attrs
        }

        binding.blackoutOverlay.setOnClickListener {
            val now = System.currentTimeMillis()
            if (now - lastTapMs < 400L) {
                binding.switchDimMode.isChecked = false
            }
            lastTapMs = now
        }

        adapter = AccountAdapter(
            items = emptyList(),
            onToggleEnabled = { acc, enabled ->
                store.upsertAccount(acc.copy(enabled = enabled))
                refreshUi()
            },
            onLaunch = { acc ->
                saveQuickConfig()
                GameLauncher.launchAccount(this, acc, store.getDefaultPlaceId())
            },
            onCheck = { acc -> checkSingleAccount(acc) },
            onEdit = { acc -> showAccountDialog(acc) },
            onDelete = { acc ->
                AlertDialog.Builder(this)
                    .setTitle("Xóa tài khoản?")
                    .setMessage("Xóa ${acc.username} khỏi danh sách?")
                    .setPositiveButton("Xóa") { _, _ ->
                        store.deleteAccount(acc.id)
                        refreshUi()
                    }
                    .setNegativeButton("Hủy", null)
                    .show()
            }
        )

        binding.rvAccounts.layoutManager = LinearLayoutManager(this)
        binding.rvAccounts.adapter = adapter

        binding.btnAddAccount.setOnClickListener { showAccountDialog(null) }
        binding.btnQuickLogin.setOnClickListener {
            saveQuickConfig()
            startActivity(Intent(this, QuickLoginActivity::class.java))
        }
        binding.btnLow3dTips.setOnClickListener { showLow3dDialog() }
        binding.btnStartAll.setOnClickListener { startAllAndMonitor() }
        binding.btnStopService.setOnClickListener { stopMonitorService() }
    }

    private fun showLow3dDialog() {
        val fflagsJson = "{\n" +
            "  \"DFIntTaskSchedulerTargetFps\": 10,\n" +
            "  \"FFlagDebugDisableTelemetryEphemeralCounter\": true,\n" +
            "  \"FFlagDisablePostFx\": true,\n" +
            "  \"FIntRenderShadowIntensity\": 0,\n" +
            "  \"FIntDebugForceMSAASamples\": 0,\n" +
            "  \"DFFlagTextureQualityOverrideEnabled\": true,\n" +
            "  \"DFIntTextureQualityOverride\": 0,\n" +
            "  \"FIntTerrainArraySliceSize\": 0\n" +
            "}"

        AlertDialog.Builder(this)
            .setTitle("Giảm đồ họa 3D & RAM")
            .setMessage(
                "Trên Android không root, app ngoài không thể tự tắt engine 3D bên trong APK Roblox chính thức (chỉnh sửa trực tiếp APK dễ bị khóa acc).\n\n" +
                "Cách giảm RAM/nóng tối đa:\n" +
                "• Dùng preset FFlags bên dưới (khóa 10 FPS, tắt bóng/post-FX/hạ texture tối thiểu) cho bản clone/PC hỗ trợ ClientAppSettings.json.\n" +
                "• Đặt ngưỡng 'RAM MB' (mặc định 500 MB) để app không mở dồn khi máy yếu.\n" +
                "• Bật 'Tắt màn đen' để tắt pixel trên màn OLED khi treo.\n" +
                "• Xóa cache Roblox định kỳ."
            )
            .setPositiveButton("Copy FFlags") { _, _ ->
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("ClientAppSettings.json", fflagsJson))
                Toast.makeText(this, "Đã copy ClientAppSettings.json siêu nhẹ", Toast.LENGTH_SHORT).show()
            }
            .setNeutralButton("Cài đặt Roblox") { _, _ ->
                try {
                    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:com.roblox.client")
                    }
                    startActivity(intent)
                } catch (_: Exception) {
                    Toast.makeText(this, "Không tìm thấy gói com.roblox.client", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Đóng", null)
            .show()
    }

    private fun saveQuickConfig() {
        store.setDefaultPlaceId(binding.etDefaultPlaceId.text.toString())
        val sec = binding.etIntervalSec.text.toString().toIntOrNull() ?: 90
        store.setCheckIntervalSeconds(sec)
        val minRam = binding.etMinRamMb.text.toString().toIntOrNull() ?: 500
        store.setMinFreeRamMb(minRam)
        store.setAutoRejoinEnabled(binding.switchAutoRejoin.isChecked)
    }

    private fun startAllAndMonitor() {
        saveQuickConfig()
        val enabled = store.getAccounts().filter { it.enabled }
        if (enabled.isEmpty()) {
            Toast.makeText(this, "Chưa có tài khoản nào được bật.", Toast.LENGTH_SHORT).show()
            return
        }

        val serviceIntent = Intent(this, AfkMonitorService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(serviceIntent)
        } else {
            startService(serviceIntent)
        }

        val defaultPlace = store.getDefaultPlaceId()
        val minRam = store.getMinFreeRamMb()
        lifecycleScope.launch {
            enabled.forEachIndexed { index, acc ->
                val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                val mi = ActivityManager.MemoryInfo()
                am.getMemoryInfo(mi)
                val freeMb = mi.availMem / (1024 * 1024)
                if (index > 0 && freeMb < minRam) {
                    Toast.makeText(
                        this@MainActivity,
                        "RAM trống thấp (${freeMb}MB < ${minRam}MB), tạm dừng mở thêm acc để tránh lag!",
                        Toast.LENGTH_LONG
                    ).show()
                    return@launch
                }
                GameLauncher.launchAccount(this@MainActivity, acc, defaultPlace)
                if (index < enabled.lastIndex) {
                    delay(5000L)
                }
            }
        }
        refreshUi()
    }

    private fun stopMonitorService() {
        stopService(Intent(this, AfkMonitorService::class.java))
        AfkMonitorService.isRunning = false
        refreshUi()
    }

    private fun checkSingleAccount(acc: RobloxAccount) {
        lifecycleScope.launch(Dispatchers.IO) {
            var uid = acc.userId
            var name = acc.username
            if (uid <= 0L && acc.cookie.isNotBlank()) {
                val user = RobloxApi.fetchAuthenticatedUser(acc.cookie)
                if (user != null) {
                    uid = user.userId
                    name = user.username
                }
            }
            val map = RobloxApi.fetchPresence(listOf(uid), acc.cookie)
            val status = map[uid]?.statusLabel() ?: "Không lấy được trạng thái"
            store.upsertAccount(acc.copy(userId = uid, username = name, lastStatus = status))
            withContext(Dispatchers.Main) {
                refreshUi()
            }
        }
    }

    private fun showAccountDialog(existing: RobloxAccount?) {
        val dialogBinding = DialogAccountBinding.inflate(LayoutInflater.from(this))
        if (existing != null) {
            dialogBinding.etDisplayName.setText(existing.username)
            if (existing.userId > 0L) dialogBinding.etUserId.setText(existing.userId.toString())
            dialogBinding.etCookie.setText(existing.cookie)
            dialogBinding.etPlaceId.setText(existing.placeId)
            dialogBinding.etPrivateLink.setText(existing.privateServerLink)
            dialogBinding.etPackageName.setText(existing.packageName)
        } else {
            dialogBinding.etPlaceId.setText(binding.etDefaultPlaceId.text.toString())
        }

        AlertDialog.Builder(this)
            .setTitle(if (existing == null) "Thêm tài khoản bằng Cookie" else "Sửa tài khoản")
            .setView(dialogBinding.root)
            .setPositiveButton("Lưu") { _, _ ->
                val cookie = RobloxApi.normalizeCookie(dialogBinding.etCookie.text.toString())
                val rawName = dialogBinding.etDisplayName.text.toString().trim()
                val rawUid = dialogBinding.etUserId.text.toString().trim().toLongOrNull() ?: 0L
                val placeId = dialogBinding.etPlaceId.text.toString().trim()
                val privateLink = dialogBinding.etPrivateLink.text.toString().trim()
                val pkg = dialogBinding.etPackageName.text.toString().trim().ifBlank { "com.roblox.client" }

                val account = (existing ?: RobloxAccount(username = rawName.ifBlank { "Account" })).copy(
                    username = rawName.ifBlank { "Account" },
                    userId = rawUid,
                    cookie = cookie,
                    placeId = placeId,
                    privateServerLink = privateLink,
                    packageName = pkg
                )
                store.upsertAccount(account)
                refreshUi()

                if (rawUid <= 0L && cookie.isNotBlank()) {
                    checkSingleAccount(account)
                }
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun refreshUi() {
        val accounts = store.getAccounts()
        adapter.submitList(accounts)
        binding.tvEmpty.visibility = if (accounts.isEmpty()) View.VISIBLE else View.GONE

        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        val availMb = mi.availMem / (1024 * 1024)
        val enabledCount = accounts.count { it.enabled }

        binding.tvStats.text = "RAM trống: $availMb MB | Đang bật: $enabledCount/${accounts.size}"
        binding.tvServiceStatus.text = if (AfkMonitorService.isRunning) {
            "Trạng thái: Đang giám sát nền (mỗi ${store.getCheckIntervalSeconds()}s, ngưỡng RAM ${store.getMinFreeRamMb()}MB)"
        } else {
            "Trạng thái: Đang nghỉ"
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 100)
            }
        }
    }
}
