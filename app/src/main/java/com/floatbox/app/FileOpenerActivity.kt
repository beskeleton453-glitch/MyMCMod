package com.floatbox.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast

class FileOpenerActivity : Activity() {

    companion object {
        const val EXTRA_MODE = "mode"
        const val MODE_IMPORT_ANY = "import_any"
        const val MODE_INSTALL_APK = "install_apk"
        const val EXTRA_APK_PATH = "apk_path"
        private const val REQ_PICK = 2001
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val mode = intent.getStringExtra(EXTRA_MODE) ?: MODE_IMPORT_ANY
        when (mode) {
            MODE_INSTALL_APK -> {
                val path = intent.getStringExtra(EXTRA_APK_PATH) ?: ""
                if (!FileImportHelper.installApkFile(this, path)) {
                    Toast.makeText(this, "Không thể mở trình cài APK", Toast.LENGTH_SHORT).show()
                }
                finish()
            }
            else -> {
                val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(
                        Intent.EXTRA_MIME_TYPES,
                        arrayOf(
                            "application/zip",
                            "application/x-zip-compressed",
                            "application/vnd.android.package-archive",
                            "text/plain",
                            "text/html",
                            "text/javascript",
                            "application/javascript",
                            "application/json",
                            "text/markdown",
                            "*/*"
                        )
                    )
                }
                startActivityForResult(Intent.createChooser(pick, "Chọn tệp ZIP / APK / TXT / HTML / JS"), REQ_PICK)
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PICK && resultCode == RESULT_OK) {
            val uri: Uri? = data?.data
            if (uri != null) {
                val res = FileImportHelper.handleImport(this, uri)
                Toast.makeText(this, res.message, Toast.LENGTH_LONG).show()
                if (res.ok && res.appIdToOpen != null) {
                    val svc = Intent(this, FloatingWindowService::class.java).apply {
                        action = FloatingWindowService.ACTION_OPEN_APP
                        putExtra(FloatingWindowService.EXTRA_APP_ID, res.appIdToOpen)
                        putExtra(FloatingWindowService.EXTRA_APP_TITLE, res.titleToOpen ?: "Tệp đã nhập")
                    }
                    startService(svc)
                }
            }
        }
        finish()
    }
}
