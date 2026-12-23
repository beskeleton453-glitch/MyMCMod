package com.rblafk.manager.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.rblafk.manager.data.AccountStore
import com.rblafk.manager.data.RobloxAccount
import com.rblafk.manager.databinding.ActivityQuickLoginBinding
import com.rblafk.manager.net.QuickLoginTicket
import com.rblafk.manager.net.RobloxApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class QuickLoginActivity : AppCompatActivity() {

    private lateinit var binding: ActivityQuickLoginBinding
    private lateinit var store: AccountStore
    private var currentTicket: QuickLoginTicket? = null
    private var pollJob: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityQuickLoginBinding.inflate(layoutInflater)
        setContentView(binding.root)
        store = AccountStore(applicationContext)

        binding.btnRegenerate.setOnClickListener { startQuickLoginFlow() }
        binding.btnCopyCode.setOnClickListener {
            val code = currentTicket?.code ?: return@setOnClickListener
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Roblox Quick Login", code))
            Toast.makeText(this, "Đã sao chép mã: $code", Toast.LENGTH_SHORT).show()
        }
        binding.btnOpenQuickPage.setOnClickListener {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.roblox.com/vi/crossdevicelogin/ConfirmCode")))
            } catch (_: Exception) {
                Toast.makeText(this, "Không mở được trình duyệt", Toast.LENGTH_SHORT).show()
            }
        }
        binding.btnFallbackWeb.setOnClickListener {
            startActivity(Intent(this, WebLoginActivity::class.java))
        }

        startQuickLoginFlow()
    }

    private fun startQuickLoginFlow() {
        pollJob?.cancel()
        val oldCode = currentTicket?.code
        currentTicket = null
        binding.btnCopyCode.isEnabled = false
        binding.tvQuickCode.text = "------"
        binding.progressQuick.visibility = View.VISIBLE
        binding.tvQuickStatus.text = "Đang tạo mã Đăng Nhập Nhanh..."

        pollJob = lifecycleScope.launch(Dispatchers.IO) {
            if (!oldCode.isNullOrBlank()) {
                RobloxApi.cancelQuickLogin(oldCode)
            }
            val ticket = RobloxApi.createQuickLoginCode()
            if (ticket == null) {
                withContext(Dispatchers.Main) {
                    binding.progressQuick.visibility = View.GONE
                    binding.tvQuickStatus.text = "Không tạo được mã (kiểm tra mạng/VPN rồi bấm Tạo mã mới)."
                }
                return@launch
            }
            currentTicket = ticket
            withContext(Dispatchers.Main) {
                binding.tvQuickCode.text = ticket.code
                binding.btnCopyCode.isEnabled = true
                binding.tvQuickStatus.text = "Đang chờ bạn nhập mã trên roblox.com/vi/crossdevicelogin/ConfirmCode..."
            }

            while (isActive) {
                delay(3500L)
                val st = RobloxApi.checkQuickLoginStatus(ticket.code, ticket.privateKey)
                when (st.status) {
                    "UserLinked" -> withContext(Dispatchers.Main) {
                        binding.tvQuickStatus.text = "Đã thấy tài khoản (${st.accountName}). Hãy bấm Xác nhận cấp quyền!"
                    }
                    "Validated" -> {
                        withContext(Dispatchers.Main) {
                            binding.tvQuickStatus.text = "Đã xác nhận! Đang lấy phiên đăng nhập..."
                        }
                        val cookie = RobloxApi.exchangeQuickLoginForCookie(ticket.code, ticket.privateKey)
                        if (!cookie.isNullOrBlank()) {
                            val user = RobloxApi.fetchAuthenticatedUser(cookie)
                            store.upsertAccount(
                                RobloxAccount(
                                    username = user?.username ?: st.accountName.ifBlank { "Account" },
                                    userId = user?.userId ?: 0L,
                                    cookie = cookie,
                                    placeId = store.getDefaultPlaceId(),
                                    lastStatus = "Đã đăng nhập (Quick Login)"
                                )
                            )
                            currentTicket = null
                            withContext(Dispatchers.Main) {
                                binding.progressQuick.visibility = View.GONE
                                Toast.makeText(
                                    this@QuickLoginActivity,
                                    "Đã lưu ${user?.username ?: "tài khoản"} thành công!",
                                    Toast.LENGTH_SHORT
                                ).show()
                                finish()
                            }
                        } else {
                            withContext(Dispatchers.Main) {
                                binding.progressQuick.visibility = View.GONE
                                binding.tvQuickStatus.text = "Không lấy được cookie từ phiên Quick Login. Hãy thử tạo mã mới hoặc nhập cookie trực tiếp."
                            }
                        }
                        return@launch
                    }
                    "Cancelled", "Expired" -> {
                        withContext(Dispatchers.Main) {
                            binding.progressQuick.visibility = View.GONE
                            binding.btnCopyCode.isEnabled = false
                            binding.tvQuickStatus.text = "Mã đã hết hạn hoặc bị hủy. Bấm 'Tạo mã mới'."
                        }
                        return@launch
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        pollJob?.cancel()
        val code = currentTicket?.code
        if (!code.isNullOrBlank()) {
            Thread { RobloxApi.cancelQuickLogin(code) }.start()
        }
        super.onDestroy()
    }
}
