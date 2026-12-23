package com.rblafk.manager.data

import org.json.JSONObject
import java.util.UUID

data class RobloxAccount(
    val id: String = UUID.randomUUID().toString(),
    val username: String,
    val userId: Long = 0L,
    val cookie: String = "",
    val placeId: String = "",
    val privateServerLink: String = "",
    val packageName: String = "com.roblox.client",
    val enabled: Boolean = true,
    val lastStatus: String = "Chưa kiểm tra"
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("username", username)
        put("userId", userId)
        put("cookie", cookie)
        put("placeId", placeId)
        put("privateServerLink", privateServerLink)
        put("packageName", packageName.ifBlank { "com.roblox.client" })
        put("enabled", enabled)
        put("lastStatus", lastStatus)
    }

    companion object {
        fun fromJson(obj: JSONObject): RobloxAccount = RobloxAccount(
            id = obj.optString("id", UUID.randomUUID().toString()),
            username = obj.optString("username", "Account"),
            userId = obj.optLong("userId", 0L),
            cookie = obj.optString("cookie", ""),
            placeId = obj.optString("placeId", ""),
            privateServerLink = obj.optString("privateServerLink", ""),
            packageName = obj.optString("packageName", "com.roblox.client").ifBlank { "com.roblox.client" },
            enabled = obj.optBoolean("enabled", true),
            lastStatus = obj.optString("lastStatus", "Chưa kiểm tra")
        )
    }
}
