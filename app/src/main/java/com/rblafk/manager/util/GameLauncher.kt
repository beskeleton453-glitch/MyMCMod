package com.rblafk.manager.util

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import com.rblafk.manager.data.RobloxAccount

object GameLauncher {

    fun launchAccount(context: Context, account: RobloxAccount, defaultPlaceId: String): Boolean {
        val placeId = account.placeId.ifBlank { defaultPlaceId }.trim()
        val privateLink = account.privateServerLink.trim()

        val uri: Uri = when {
            privateLink.startsWith("https://") || privateLink.startsWith("roblox://") -> {
                Uri.parse(privateLink)
            }
            placeId.isNotBlank() -> {
                Uri.parse("roblox://experiences/start?placeId=$placeId")
            }
            else -> {
                Toast.makeText(context, "Chưa nhập Place ID cho ${account.username}", Toast.LENGTH_SHORT).show()
                return false
            }
        }

        val targetPackage = account.packageName.ifBlank { "com.roblox.client" }
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            setPackage(targetPackage)
        }

        return try {
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            // Fallback without strict package restriction
            try {
                val fallback = Intent(Intent.ACTION_VIEW, uri).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
                true
            } catch (_: Exception) {
                Toast.makeText(
                    context,
                    "Không mở được gói $targetPackage. Hãy kiểm tra đã cài Roblox/clone chưa.",
                    Toast.LENGTH_LONG
                ).show()
                false
            }
        }
    }
}
