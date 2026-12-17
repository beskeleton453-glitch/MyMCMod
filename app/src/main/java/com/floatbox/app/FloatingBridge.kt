package com.floatbox.app

import android.Manifest
import android.app.ActivityManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.ContactsContract
import android.webkit.JavascriptInterface
import android.widget.Toast
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader

import android.provider.Settings
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import android.net.TrafficStats
import android.provider.Settings as SysSettings
import java.net.URL
import java.util.UUID
import java.util.concurrent.TimeUnit

class FloatingBridge(
    private val context: Context,
    private val service: FloatingWindowService?,
    private val windowId: String
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var torchEnabled = false
    private var shellCwd: String = context.filesDir.absolutePath

    @JavascriptInterface
    fun toast(msg: String) {
        mainHandler.post { Toast.makeText(context, msg, Toast.LENGTH_SHORT).show() }
    }

    @JavascriptInterface
    fun vibrate(ms: Long) {
        try {
            val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(ms.coerceIn(10, 1500), VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                v.vibrate(ms.coerceIn(10, 1500))
            }
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun copy(text: String) {
        mainHandler.post {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("FloatBox", text))
            Toast.makeText(context, "Đã sao chép", Toast.LENGTH_SHORT).show()
        }
    }

    @JavascriptInterface
    fun paste(): String {
        return try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString() ?: ""
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun saveData(key: String, value: String) {
        AppletStore.saveKV(context, key, value)
    }

    @JavascriptInterface
    fun loadData(key: String): String = AppletStore.loadKV(context, key)

    @JavascriptInterface
    fun openApp(appId: String, title: String) {
        mainHandler.post { service?.openAppWindow(appId, title.ifBlank { appId }) }
    }

    @JavascriptInterface
    fun closeWindow() {
        mainHandler.post { service?.closeWindowById(windowId) }
    }

    @JavascriptInterface
    fun openUrl(url: String) {
        mainHandler.post {
            try {
                val safe = if (url.startsWith("http://") || url.startsWith("https://")) url else "https://$url"
                val i = Intent(Intent.ACTION_VIEW, Uri.parse(safe)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(i)
            } catch (e: Exception) {
                toast("Không mở được liên kết")
            }
        }
    }

    @JavascriptInterface
    fun pickFile() {
        mainHandler.post {
            val i = Intent(context, FileOpenerActivity::class.java).apply {
                putExtra(FileOpenerActivity.EXTRA_MODE, FileOpenerActivity.MODE_IMPORT_ANY)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(i)
        }
    }

    @JavascriptInterface
    fun installApk(path: String) {
        mainHandler.post {
            val i = Intent(context, FileOpenerActivity::class.java).apply {
                putExtra(FileOpenerActivity.EXTRA_MODE, FileOpenerActivity.MODE_INSTALL_APK)
                putExtra(FileOpenerActivity.EXTRA_APK_PATH, path)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(i)
        }
    }

    @JavascriptInterface
    fun shell(command: String): String {
        val trimmed = command.trim()
        if (trimmed.isEmpty()) return JSONObject().put("output", "").put("cwd", shellCwd).put("code", 0).toString()

        if (trimmed == "cd" || trimmed.startsWith("cd ")) {
            val target = trimmed.removePrefix("cd").trim().ifEmpty { context.filesDir.absolutePath }
            val next = if (target.startsWith("/")) File(target) else File(shellCwd, target)
            return if (next.exists() && next.isDirectory) {
                shellCwd = next.canonicalPath
                JSONObject().put("output", "").put("cwd", shellCwd).put("code", 0).toString()
            } else {
                JSONObject().put("output", "cd: không tìm thấy thư mục: $target").put("cwd", shellCwd).put("code", 1).toString()
            }
        }

        return try {
            val pb = ProcessBuilder("/system/bin/sh", "-c", trimmed)
            pb.directory(File(shellCwd))
            pb.redirectErrorStream(true)
            val proc = pb.start()
            val finished = proc.waitFor(12, TimeUnit.SECONDS)
            if (!finished) {
                proc.destroyForcibly()
                return JSONObject()
                    .put("output", "[Quá thời gian 12s — lệnh đã bị dừng]")
                    .put("cwd", shellCwd)
                    .put("code", 124)
                    .toString()
            }
            val sb = StringBuilder()
            BufferedReader(InputStreamReader(proc.inputStream)).use { reader ->
                var line: String?
                var chars = 0
                while (reader.readLine().also { line = it } != null && chars < 24000) {
                    sb.append(line).append('\n')
                    chars += (line?.length ?: 0) + 1
                }
            }
            JSONObject()
                .put("output", sb.toString().trimEnd('\n'))
                .put("cwd", shellCwd)
                .put("code", proc.exitValue())
                .toString()
        } catch (e: Exception) {
            JSONObject()
                .put("output", "Lỗi thực thi: ${e.message}")
                .put("cwd", shellCwd)
                .put("code", -1)
                .toString()
        }
    }

    @JavascriptInterface
    fun setTorch(on: Boolean): Boolean {
        return try {
            val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val id = cm.cameraIdList.firstOrNull() ?: return false
            cm.setTorchMode(id, on)
            torchEnabled = on
            true
        } catch (e: Exception) {
            toast("Đèn pin cần quyền Camera hoặc máy không hỗ trợ")
            false
        }
    }

    @JavascriptInterface
    fun isTorchOn(): Boolean = torchEnabled

    @JavascriptInterface
    fun getVolumes(): String {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        fun pack(stream: Int) = JSONObject().apply {
            put("current", am.getStreamVolume(stream))
            put("max", am.getStreamMaxVolume(stream))
        }
        return JSONObject().apply {
            put("music", pack(AudioManager.STREAM_MUSIC))
            put("ring", pack(AudioManager.STREAM_RING))
            put("alarm", pack(AudioManager.STREAM_ALARM))
            put("notification", pack(AudioManager.STREAM_NOTIFICATION))
        }.toString()
    }

    @JavascriptInterface
    fun setVolume(type: String, value: Int) {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val stream = when (type) {
            "ring" -> AudioManager.STREAM_RING
            "alarm" -> AudioManager.STREAM_ALARM
            "notification" -> AudioManager.STREAM_NOTIFICATION
            else -> AudioManager.STREAM_MUSIC
        }
        try {
            am.setStreamVolume(stream, value.coerceIn(0, am.getStreamMaxVolume(stream)), 0)
        } catch (_: Exception) {
            toast("Không có quyền chỉnh kênh âm lượng này")
        }
    }

    @JavascriptInterface
    fun setBlueLightFilter(enabled: Boolean, alphaPercent: Int, warmthPercent: Int) {
        mainHandler.post {
            service?.updateBlueLightFilter(enabled, alphaPercent, warmthPercent)
        }
    }

    @JavascriptInterface
    fun getBlueLightFilter(): String {
        val prefs = context.getSharedPreferences("floatbox_prefs", Context.MODE_PRIVATE)
        return JSONObject().apply {
            put("enabled", prefs.getBoolean(AppletStore.KEY_BLUE_FILTER_ON, false))
            put("alpha", prefs.getInt(AppletStore.KEY_BLUE_FILTER_ALPHA, 30))
            put("warmth", prefs.getInt(AppletStore.KEY_BLUE_FILTER_WARMTH, 70))
        }.toString()
    }

    @JavascriptInterface
    fun getSystemInfo(): String {
        val actMgr = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        actMgr.getMemoryInfo(memInfo)

        val stat = StatFs(Environment.getDataDirectory().path)
        val totalStorage = stat.blockCountLong * stat.blockSizeLong
        val freeStorage = stat.availableBlocksLong * stat.blockSizeLong

        val bat = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = bat?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = bat?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val pct = if (level >= 0 && scale > 0) (level * 100 / scale) else -1
        val tempC = (bat?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        val status = bat?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

        val dm = context.resources.displayMetrics
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val netType = try {
            val caps = cm.getNetworkCapabilities(cm.activeNetwork)
            when {
                caps == null -> "Ngoại tuyến"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Dữ liệu di động"
                else -> "Đã kết nối"
            }
        } catch (_: Exception) { "Không rõ" }

        return JSONObject().apply {
            put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
            put("android", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            put("abi", Build.SUPPORTED_ABIS.joinToString(", "))
            put("ramTotalMB", memInfo.totalMem / (1024 * 1024))
            put("ramFreeMB", memInfo.availMem / (1024 * 1024))
            put("storageTotalGB", String.format("%.1f", totalStorage / 1e9))
            put("storageFreeGB", String.format("%.1f", freeStorage / 1e9))
            put("batteryPct", pct)
            put("batteryTempC", tempC)
            put("charging", charging)
            put("screen", "${dm.widthPixels} x ${dm.heightPixels} (${dm.densityDpi} dpi)")
            put("network", netType)
        }.toString()
    }

    @JavascriptInterface
    fun getInstalledApps(): String {
        val pm = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(intent, 0)
        val arr = JSONArray()
        apps.map {
            Pair(it.loadLabel(pm).toString(), it.activityInfo.packageName)
        }.distinctBy { it.second }
            .sortedBy { it.first.lowercase() }
            .forEach { (name, pkg) ->
                arr.put(JSONObject().put("name", name).put("pkg", pkg))
            }
        return arr.toString()
    }

    @JavascriptInterface
    fun launchApp(packageName: String) {
        mainHandler.post {
            try {
                val i = context.packageManager.getLaunchIntentForPackage(packageName)
                if (i != null) {
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(i)
                } else {
                    toast("Không mở được ứng dụng")
                }
            } catch (_: Exception) {
                toast("Lỗi khởi chạy ứng dụng")
            }
        }
    }

    @JavascriptInterface
    fun getContacts(): String {
        val arr = JSONArray()
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            return JSONObject().put("error", "permission_denied").put("items", arr).toString()
        }
        try {
            val cursor = context.contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                arrayOf(
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                ),
                null,
                null,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC"
            )
            cursor?.use {
                var count = 0
                while (it.moveToNext() && count < 120) {
                    arr.put(
                        JSONObject()
                            .put("name", it.getString(0) ?: "")
                            .put("phone", it.getString(1) ?: "")
                    )
                    count++
                }
            }
        } catch (_: Exception) {
        }
        return JSONObject().put("error", "").put("items", arr).toString()
    }

    @JavascriptInterface
    fun dialNumber(phone: String) {
        mainHandler.post {
            try {
                val i = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$phone"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(i)
            } catch (_: Exception) {
                toast("Không mở được trình quay số")
            }
        }
    }

    @JavascriptInterface
    fun listFiles(path: String): String {
        val target = if (path.isBlank()) context.filesDir.absolutePath else path
        val dir = File(target)
        val arr = JSONArray()
        if (!dir.exists() || !dir.isDirectory) {
            return JSONObject().put("cwd", target).put("items", arr).put("error", "Không mở được thư mục").toString()
        }
        val list = dir.listFiles()?.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() })) ?: emptyList()
        for (f in list.take(150)) {
            arr.put(
                JSONObject()
                    .put("name", f.name)
                    .put("path", f.absolutePath)
                    .put("isDir", f.isDirectory)
                    .put("size", if (f.isFile) f.length() else 0)
            )
        }
        return JSONObject().put("cwd", dir.absolutePath).put("parent", dir.parent ?: "").put("items", arr).put("error", "").toString()
    }

    @JavascriptInterface
    fun readFileText(path: String): String {
        return try {
            File(path).readText().take(120_000)
        } catch (e: Exception) {
            "Lỗi đọc tệp: ${e.message}"
        }
    }

    @JavascriptInterface
    fun writeFileText(path: String, content: String): Boolean {
        return try {
            val f = if (path.startsWith("/")) File(path) else File(context.filesDir, path)
            f.parentFile?.mkdirs()
            f.writeText(content)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun listCustomApplets(): String = AppletStore.appletsToJsonArray(context)

    @JavascriptInterface
    fun saveCustomApplet(id: String, name: String, icon: String, color: String, html: String): String {
        val finalId = id.ifBlank { "code_" + UUID.randomUUID().toString().take(8) }
        AppletStore.saveApplet(
            context,
            CustomApplet(
                id = finalId,
                name = name.ifBlank { "App tự tạo" },
                icon = icon.ifBlank { "⚡" },
                color = color.ifBlank { "#38BDF8" },
                html = html,
                sourceType = "code"
            )
        )
        mainHandler.post { service?.refreshMenuIfVisible() }
        return finalId
    }

    @JavascriptInterface
    fun deleteCustomApplet(id: String): Boolean {
        val ok = AppletStore.deleteApplet(context, id)
        mainHandler.post { service?.refreshMenuIfVisible() }
        return ok
    }

    @JavascriptInterface
    fun getAppletHtml(id: String): String = AppletStore.getApplet(context, id)?.html ?: ""

    @JavascriptInterface
    fun getSettings(): String {
        return JSONObject().apply {
            put("autoDockSec", AppletStore.getAutoDockSec(context))
            put("bubbleSizeDp", AppletStore.getBubbleSizeDp(context))
            put("windowAlpha", AppletStore.getWindowAlpha(context).toDouble())
            put("autoMinWindows", AppletStore.isAutoMinWindows(context))
        }.toString()
    }

    @JavascriptInterface
    fun updateSettings(autoDockSec: Int, bubbleSizeDp: Int, windowAlpha: Double, autoMinWindows: Boolean) {
        AppletStore.setAutoDockSec(context, autoDockSec)
        AppletStore.setBubbleSizeDp(context, bubbleSizeDp)
        AppletStore.setWindowAlpha(context, windowAlpha.toFloat())
        AppletStore.setAutoMinWindows(context, autoMinWindows)
        mainHandler.post { service?.applySettings() }
    }

    @JavascriptInterface
    fun showKeyboard() {
        mainHandler.post { service?.forceShowKeyboardForWindow(windowId) }
    }

    @JavascriptInterface
    fun hideKeyboard() {
        mainHandler.post { service?.hideKeyboardForWindow(windowId) }
    }

    // ── AUTO CLICKER BRIDGE ──
    @JavascriptInterface
    fun isAccessibilityEnabled(): Boolean = AutoClickAccessibilityService.instance != null

    @JavascriptInterface
    fun openAccessibilitySettings() {
        mainHandler.post {
            try {
                val i = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(i)
                toast("Tìm 'FloatBox Pro' và bật lên để dùng Auto Click")
            } catch (_: Exception) {
                toast("Không mở được cài đặt Trợ năng")
            }
        }
    }

    @JavascriptInterface
    fun startAutoClick(x: Double, y: Double, intervalMs: Long, count: Int): Boolean {
        if (AutoClickAccessibilityService.instance == null) {
            toast("Hãy bật quyền Trợ năng (Accessibility) cho FloatBox Pro trước!")
            return false
        }
        AutoClickAccessibilityService.startClicking(x.toFloat(), y.toFloat(), intervalMs, count)
        return true
    }

    @JavascriptInterface
    fun stopAutoClick() {
        AutoClickAccessibilityService.stopClicking()
    }

    @JavascriptInterface
    fun isAutoClickRunning(): Boolean = AutoClickAccessibilityService.isRunningAutoClick

    // ── TERMUX PRO STORAGE & TOOL DOWNLOAD ──
    @JavascriptInterface
    fun getHomeDir(): String = context.filesDir.absolutePath

    @JavascriptInterface
    fun downloadToolToStorage(urlStr: String, fileName: String): String {
        return try {
            val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "tool.sh" }
            val dir = File(context.filesDir, "tools").apply { mkdirs() }
            val dest = File(dir, safeName)
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = 15000
                instanceFollowRedirects = true
            }
            conn.inputStream.use { input ->
                dest.outputStream().use { out -> input.copyTo(out) }
            }
            dest.setExecutable(true)
            JSONObject().put("ok", true).put("path", dest.absolutePath).put("size", dest.length()).toString()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: "Lỗi tải tool").toString()
        }
    }

    @JavascriptInterface
    fun saveShellScript(fileName: String, content: String): String {
        return try {
            val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "script.sh" }
            val dir = File(context.filesDir, "scripts").apply { mkdirs() }
            val dest = File(dir, safeName)
            dest.writeText(content)
            dest.setExecutable(true)
            dest.absolutePath
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun listShellBinaries(): String {
        val bins = listOf("sh", "toybox", "busybox", "ls", "cat", "grep", "sed", "awk", "find", "tar", "gzip", "unzip", "curl", "wget", "ping", "ip", "ps", "df", "free", "python3", "git")
        val arr = JSONArray()
        val paths = listOf("/system/bin/", "/system/xbin/", "/vendor/bin/")
        for (b in bins) {
            val found = paths.any { File(it + b).exists() }
            arr.put(JSONObject().put("name", b).put("ok", found))
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun showAutoClickBar(intervalMs: Long, repeatCycles: Int) {
        mainHandler.post { service?.showAutoClickOverlay(intervalMs, repeatCycles) }
    }

    @JavascriptInterface
    fun hideAutoClickBar() {
        mainHandler.post { service?.hideAutoClickOverlay() }
    }


    // ── v4 POWER BRIDGES (1,2,4,5,6,8,17,22,26,35,36,37,48,49,62,63,72,80,93,95) ──
    @JavascriptInterface
    fun startAutoSwipe(x1: Double, y1: Double, x2: Double, y2: Double, durMs: Long, intervalMs: Long, count: Int): Boolean {
        if (AutoClickAccessibilityService.instance == null) { toast("Bật quyền Trợ năng trước!"); return false }
        AutoClickAccessibilityService.startAutoSwipe(x1.toFloat(), y1.toFloat(), x2.toFloat(), y2.toFloat(), durMs, intervalMs, count)
        return true
    }

    @JavascriptInterface
    fun playMacroJson(json: String, repeat: Boolean): Boolean {
        if (AutoClickAccessibilityService.instance == null) { toast("Bật quyền Trợ năng trước!"); return false }
        return try {
            val arr = JSONArray(json)
            val list = mutableListOf<MacroStep>()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                list.add(MacroStep(
                    o.optString("type", "tap"),
                    o.optDouble("x1", 500.0).toFloat(),
                    o.optDouble("y1", 1000.0).toFloat(),
                    o.optDouble("x2", 500.0).toFloat(),
                    o.optDouble("y2", 400.0).toFloat(),
                    o.optLong("dur", 250L),
                    o.optLong("delay", 200L)
                ))
            }
            AutoClickAccessibilityService.playMacro(list, repeat)
            true
        } catch (_: Exception) { false }
    }

    @JavascriptInterface
    fun takeScreenshot(): Boolean {
        val ok = AutoClickAccessibilityService.triggerScreenshot()
        if (!ok) toast("Cần bật Trợ năng (Android 9+) để chụp nhanh!")
        return ok
    }

    @JavascriptInterface
    fun toggleCrosshair(show: Boolean, colorHex: String, sizeDp: Int) {
        mainHandler.post { service?.setCrosshair(show, colorHex, sizeDp) }
    }

    @JavascriptInterface
    fun toggleKeepScreenOn(on: Boolean) {
        mainHandler.post { service?.setKeepScreenOn(on) }
    }

    @JavascriptInterface
    fun toggleNetSpeedPill(show: Boolean) {
        mainHandler.post { service?.setNetSpeedPill(show) }
    }

    @JavascriptInterface
    fun toggleFpsPingPill(show: Boolean) {
        mainHandler.post { service?.setFpsPingPill(show) }
    }

    @JavascriptInterface
    fun toggleEdgeGesture(show: Boolean) {
        mainHandler.post { service?.setEdgeGesture(show) }
    }

    @JavascriptInterface
    fun setAdBlockEnabled(enabled: Boolean) {
        AppletStore.saveKV(context, "adblock_on", if (enabled) "1" else "0")
        toast(if (enabled) "Đã bật chặn quảng cáo cơ bản" else "Đã tắt chặn quảng cáo")
    }

    @JavascriptInterface
    fun getTrafficBytes(): String {
        return JSONObject().put("rx", TrafficStats.getTotalRxBytes()).put("tx", TrafficStats.getTotalTxBytes()).toString()
    }

    @JavascriptInterface
    fun scanPorts(host: String, portsCsv: String): String {
        val out = JSONArray()
        val ports = portsCsv.split(",").mapNotNull { it.trim().toIntOrNull() }.take(30)
        for (port in ports) {
            var open = false
            try {
                Socket().use { s ->
                    s.connect(InetSocketAddress(host, port), 350)
                    open = true
                }
            } catch (_: Exception) {}
            out.put(JSONObject().put("port", port).put("open", open))
        }
        return out.toString()
    }

    @JavascriptInterface
    fun scanLanSubnet(prefix: String): String {
        val arr = JSONArray()
        val p = prefix.trim().trimEnd('.')
        for (i in 1..40) {
            val ip = "$p.$i"
            try {
                if (InetAddress.getByName(ip).isReachable(120)) {
                    arr.put(ip)
                }
            } catch (_: Exception) {}
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun pingHostOnce(host: String): Int {
        return try {
            val t0 = System.currentTimeMillis()
            val ok = InetAddress.getByName(host).isReachable(1200)
            if (ok) (System.currentTimeMillis() - t0).toInt() else -1
        } catch (_: Exception) { -1 }
    }

    @JavascriptInterface
    fun exportPluginZip(name: String, icon: String, color: String, html: String): String {
        return try {
            val safe = name.replace(Regex("[^a-zA-Z0-9_-]"), "_").ifBlank { "plugin" }
            val dir = File(context.filesDir, "exports").apply { mkdirs() }
            val outZip = File(dir, "$safe.zip")
            val manifest = JSONObject().put("name", name).put("icon", icon).put("color", color).toString(2)
            ZipOutputStream(outZip.outputStream()).use { zos ->
                zos.putNextEntry(ZipEntry("manifest.json"))
                zos.write(manifest.toByteArray(Charsets.UTF_8))
                zos.closeEntry()
                zos.putNextEntry(ZipEntry("index.html"))
                zos.write(html.toByteArray(Charsets.UTF_8))
                zos.closeEntry()
            }
            outZip.absolutePath
        } catch (e: Exception) { "" }
    }

    @JavascriptInterface
    fun createZipFromDir(srcPath: String, outName: String): String {
        return try {
            val src = File(srcPath)
            if (!src.exists()) return ""
            val dir = File(context.filesDir, "exports").apply { mkdirs() }
            val out = File(dir, outName.ifBlank { "archive.zip" })
            ZipOutputStream(out.outputStream()).use { zos ->
                src.walkTopDown().filter { it.isFile }.forEach { f ->
                    val entry = if (src.isDirectory) f.relativeTo(src).path else f.name
                    zos.putNextEntry(ZipEntry(entry))
                    f.inputStream().use { it.copyTo(zos) }
                    zos.closeEntry()
                }
            }
            out.absolutePath
        } catch (_: Exception) { "" }
    }

    @JavascriptInterface
    fun getClipboardHistory(): String = AppletStore.loadKV(context, "clipboard_history").ifBlank { "[]" }

    @JavascriptInterface
    fun saveClipboardHistory(json: String) { AppletStore.saveKV(context, "clipboard_history", json) }

    @JavascriptInterface
    fun getDownloadsList(): String = AppletStore.loadKV(context, "downloads_log").ifBlank { "[]" }

    @JavascriptInterface
    fun launchPresetLayout(presetJson: String) {
        mainHandler.post {
            try {
                val arr = JSONArray(presetJson)
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    service?.openAppWindow(o.getString("id"), o.optString("title", o.getString("id")))
                }
            } catch (_: Exception) {}
        }
    }

    @JavascriptInterface
    fun openDisplaySettings() {
        mainHandler.post {
            try {
                context.startActivity(Intent(SysSettings.ACTION_DISPLAY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (_: Exception) {}
        }
    }

}
