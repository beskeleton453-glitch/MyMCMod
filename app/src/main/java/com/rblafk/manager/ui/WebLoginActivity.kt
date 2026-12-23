package com.rblafk.manager.ui

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.http.SslError
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.rblafk.manager.data.AccountStore
import com.rblafk.manager.data.RobloxAccount
import com.rblafk.manager.databinding.ActivityWebLoginBinding
import com.rblafk.manager.net.RobloxApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class WebLoginActivity : AppCompatActivity() {

    private lateinit var binding: ActivityWebLoginBinding
    private lateinit var store: AccountStore

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityWebLoginBinding.inflate(layoutInflater)
        setContentView(binding.root)
        store = AccountStore(applicationContext)

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(binding.webView, true)

        binding.webView.setBackgroundColor(Color.WHITE)
        binding.webView.setLayerType(View.LAYER_TYPE_HARDWARE, null)

        binding.webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
        }

        binding.webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                binding.webProgress.progress = newProgress
                binding.webProgress.visibility = if (newProgress >= 100) View.GONE else View.VISIBLE
            }
        }

        binding.webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                return !(url.startsWith("https://") || url.startsWith("http://"))
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                binding.tvLoginHint.text = "Đăng nhập xong bấm 'Lưu Acc'"
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true) {
                    binding.tvLoginHint.text = "Lỗi tải trang: ${error?.description}"
                }
            }

            override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler?, error: SslError?) {
                handler?.cancel()
                binding.tvLoginHint.text = "Lỗi SSL khi tải Roblox. Kiểm tra ngày giờ/VPN."
            }
        }

        binding.webView.loadUrl("https://www.roblox.com/login")
        binding.btnCaptureSession.setOnClickListener { captureCookieAndSave() }
    }

    private fun captureCookieAndSave() {
        val cookies = CookieManager.getInstance().getCookie("https://www.roblox.com") ?: ""
        val token = cookies.split(";")
            .map { it.trim() }
            .firstOrNull { it.startsWith(".ROBLOSECURITY=") }
            ?.removePrefix(".ROBLOSECURITY=")
            ?: ""

        if (token.isBlank()) {
            Toast.makeText(this, "Chưa thấy phiên đăng nhập. Hãy đăng nhập xong rồi bấm Lưu Acc.", Toast.LENGTH_LONG).show()
            return
        }

        binding.btnCaptureSession.isEnabled = false
        lifecycleScope.launch(Dispatchers.IO) {
            val user = RobloxApi.fetchAuthenticatedUser(token)
            withContext(Dispatchers.Main) {
                binding.btnCaptureSession.isEnabled = true
                if (user != null) {
                    store.upsertAccount(
                        RobloxAccount(
                            username = user.username,
                            userId = user.userId,
                            cookie = token,
                            placeId = store.getDefaultPlaceId(),
                            lastStatus = "Đã đăng nhập (Web)"
                        )
                    )
                    Toast.makeText(this@WebLoginActivity, "Đã lưu ${user.username}", Toast.LENGTH_SHORT).show()
                    finish()
                } else {
                    Toast.makeText(this@WebLoginActivity, "Không xác minh được cookie, hãy thử lại.", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    override fun onDestroy() {
        binding.webView.stopLoading()
        binding.webView.destroy()
        super.onDestroy()
    }
}
