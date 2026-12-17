package com.floatbox.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var statusTv: TextView
    private lateinit var permBtn: Button

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0B1120"))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(28), dp(20), dp(32))
        }
        scroll.addView(root)

        // Hero Header
        val hero = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(18), dp(18), dp(18))
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.parseColor("#0C4A6E"), Color.parseColor("#1E1B4B"))
            ).apply {
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), Color.parseColor("#38BDF8"))
            }
        }
        hero.addView(TextView(this).apply {
            text = "FloatBox Pro"
            setTextColor(Color.WHITE)
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
        })
        hero.addView(TextView(this).apply {
            text = "Cửa sổ nổi siêu nhẹ · 55+ ứng dụng & game · Terminal · Tạo app bằng Code · Nhập ZIP / APK / TXT"
            setTextColor(Color.parseColor("#BAE6FD"))
            textSize = 13f
            setPadding(0, dp(6), 0, dp(10))
        })
        statusTv = TextView(this).apply {
            text = ""
            textSize = 12.5f
            setTextColor(Color.parseColor("#34D399"))
        }
        hero.addView(statusTv)
        root.addView(hero)

        fun spacer(h: Int = 14) {
            root.addView(TextView(this).apply {
                layoutParams = LinearLayout.LayoutParams(1, dp(h))
            })
        }

        fun makeBtn(label: String, primary: Boolean = true, onClick: () -> Unit): Button {
            return Button(this).apply {
                text = label
                isAllCaps = false
                setTextColor(Color.WHITE)
                textSize = 14.5f
                typeface = Typeface.DEFAULT_BOLD
                background = getDrawable(if (primary) R.drawable.bg_button_primary else R.drawable.bg_button_secondary)
                setPadding(dp(16), dp(13), dp(16), dp(13))
                val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                lp.topMargin = dp(8)
                layoutParams = lp
                setOnClickListener { onClick() }
            }
        }

        spacer(14)

        permBtn = makeBtn("1. Cấp quyền hiển thị trên ứng dụng khác", false) {
            if (!Settings.canDrawOverlays(this)) {
                val i = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
                startActivity(i)
            } else {
                Toast.makeText(this, "Đã có quyền cửa sổ nổi!", Toast.LENGTH_SHORT).show()
            }
            requestOptionalPermissions()
        }
        root.addView(permBtn)

        root.addView(makeBtn("▶ Bật Bong bóng & Mở Menu nổi", true) {
            if (!ensureOverlayPermission()) return@makeBtn
            startService(Intent(this, FloatingWindowService::class.java).setAction(FloatingWindowService.ACTION_OPEN_MENU))
            moveTaskToBack(true)
        })

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            lp.topMargin = dp(8)
            layoutParams = lp
        }
        fun miniBtn(txt: String, onClick: () -> Unit): Button = Button(this).apply {
            text = txt
            isAllCaps = false
            setTextColor(Color.WHITE)
            textSize = 13f
            background = getDrawable(R.drawable.bg_button_secondary)
            val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            lp.marginEnd = dp(6)
            layoutParams = lp
            setOnClickListener { onClick() }
        }
        row.addView(miniBtn("💻 Terminal") { openQuick("terminal", "Terminal") })
        row.addView(miniBtn("🛠️ Code App") { openQuick("code_studio", "Tạo bằng Code") })
        row.addView(miniBtn("📦 Nhập tệp") {
            val i = Intent(this, FileOpenerActivity::class.java)
                .putExtra(FileOpenerActivity.EXTRA_MODE, FileOpenerActivity.MODE_IMPORT_ANY)
            startActivity(i)
        })
        root.addView(row)

        root.addView(makeBtn("⏹ Tắt cửa sổ nổi", false) {
            stopService(Intent(this, FloatingWindowService::class.java))
            Toast.makeText(this, "Đã tắt FloatBox Pro", Toast.LENGTH_SHORT).show()
        })

        spacer(18)

        // Settings Card
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#151E32"))
                cornerRadius = dp(14).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
        }
        card.addView(TextView(this).apply {
            text = "Tùy chỉnh nhanh bong bóng & popup"
            setTextColor(Color.parseColor("#38BDF8"))
            textSize = 14.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(10))
        })

        val dockLbl = TextView(this).apply {
            text = "Tự động nép góc sau: ${AppletStore.getAutoDockSec(this@MainActivity)} giây"
            setTextColor(Color.WHITE)
            textSize = 13f
        }
        val dockSeek = SeekBar(this).apply {
            max = 30
            progress = AppletStore.getAutoDockSec(this@MainActivity)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                    val v = if (p == 0) 0 else p
                    dockLbl.text = if (v == 0) "Tự động nép góc: Tắt" else "Tự động nép góc sau: $v giây"
                    AppletStore.setAutoDockSec(this@MainActivity, v)
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {}
                override fun onStopTrackingTouch(sb: SeekBar?) {
                    sendRefresh()
                }
            })
        }
        card.addView(dockLbl)
        card.addView(dockSeek)

        val sizeLbl = TextView(this).apply {
            text = "Cỡ bong bóng: ${AppletStore.getBubbleSizeDp(this@MainActivity)} dp"
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding(0, dp(10), 0, 0)
        }
        val sizeSeek = SeekBar(this).apply {
            max = 28
            progress = (AppletStore.getBubbleSizeDp(this@MainActivity) - 32).coerceIn(0, 28)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                    val dpVal = 32 + p
                    sizeLbl.text = "Cỡ bong bóng: $dpVal dp"
                    AppletStore.setBubbleSizeDp(this@MainActivity, dpVal)
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {}
                override fun onStopTrackingTouch(sb: SeekBar?) {
                    sendRefresh()
                }
            })
        }
        card.addView(sizeLbl)
        card.addView(sizeSeek)

        root.addView(card)

        spacer(14)
        root.addView(TextView(this).apply {
            text = "Mẹo: Nhấn nút ▶ để hiện bong bóng nhỏ gọn. Khi không chạm trong 10 giây, bong bóng sẽ tự động nép mờ vào mép màn hình để không vướng tầm nhìn."
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12f
            gravity = Gravity.CENTER
        })

        setContentView(scroll)
    }

    override fun onResume() {
        super.onResume()
        val hasOverlay = Settings.canDrawOverlays(this)
        statusTv.text = if (hasOverlay) "● Đã sẵn sàng — Quyền cửa sổ nổi: ĐÃ CẤP" else "● Chưa cấp quyền hiển thị trên ứng dụng khác"
        statusTv.setTextColor(if (hasOverlay) Color.parseColor("#34D399") else Color.parseColor("#FBBF24"))
        permBtn.text = if (hasOverlay) "✓ Quyền cửa sổ nổi đã bật (Cấp thêm quyền phụ)" else "1. Cấp quyền hiển thị trên ứng dụng khác"
    }

    private fun ensureOverlayPermission(): Boolean {
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "Hãy cấp quyền hiển thị trên ứng dụng khác trước!", Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            return false
        }
        return true
    }

    private fun openQuick(appId: String, title: String) {
        if (!ensureOverlayPermission()) return
        startService(Intent(this, FloatingWindowService::class.java).apply {
            action = FloatingWindowService.ACTION_OPEN_APP
            putExtra(FloatingWindowService.EXTRA_APP_ID, appId)
            putExtra(FloatingWindowService.EXTRA_APP_TITLE, title)
        })
        moveTaskToBack(true)
    }

    private fun sendRefresh() {
        if (Settings.canDrawOverlays(this)) {
            startService(Intent(this, FloatingWindowService::class.java).setAction(FloatingWindowService.ACTION_REFRESH))
        }
    }

    private fun requestOptionalPermissions() {
        val perms = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            perms.add(Manifest.permission.CAMERA)
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            perms.add(Manifest.permission.READ_CONTACTS)
        }
        if (perms.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, perms.toTypedArray(), 3001)
        }
    }
}
