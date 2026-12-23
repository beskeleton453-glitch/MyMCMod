package com.rblafk.manager.net

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class AuthUser(val userId: Long, val username: String)

data class QuickLoginTicket(
    val code: String,
    val privateKey: String,
    val expirationTime: String,
    val status: String
)

data class QuickLoginStatus(
    val status: String, // Created, UserLinked, Validated, Cancelled, Expired
    val accountName: String
)

data class PresenceInfo(
    val userId: Long,
    val presenceType: Int, // 0=Offline, 1=Online, 2=InGame, 3=InStudio
    val lastLocation: String
) {
    fun statusLabel(): String = when (presenceType) {
        2 -> "Đang trong game${if (lastLocation.isNotBlank()) " ($lastLocation)" else ""}"
        1 -> "Online (Ngoài sảnh)"
        3 -> "Đang ở Studio"
        else -> "Offline / Bị văng"
    }
}

object RobloxApi {

    private const val UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"

    private data class HttpResp(
        val code: Int,
        val body: String,
        val csrfToken: String?,
        val setCookies: List<String>
    )

    private fun postJsonWithCsrf(
        urlStr: String,
        jsonBody: String,
        rawCookie: String = ""
    ): HttpResp {
        var csrf: String? = null
        repeat(2) { attempt ->
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 10000
                readTimeout = 10000
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", UA)
                setRequestProperty("Origin", "https://www.roblox.com")
                setRequestProperty("Referer", "https://www.roblox.com/")
                if (!csrf.isNullOrBlank()) {
                    setRequestProperty("x-csrf-token", csrf)
                }
                val cookie = normalizeCookie(rawCookie)
                if (cookie.isNotBlank()) {
                    setRequestProperty("Cookie", ".ROBLOSECURITY=$cookie")
                }
            }
            try {
                OutputStreamWriter(conn.outputStream).use { it.write(jsonBody) }
                val code = conn.responseCode
                val respCsrf = conn.getHeaderField("x-csrf-token")
                val cookies = conn.headerFields["Set-Cookie"] ?: conn.headerFields["set-cookie"] ?: emptyList()
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val body = if (stream != null) BufferedReader(InputStreamReader(stream)).use { it.readText() } else ""

                if (code == 403 && !respCsrf.isNullOrBlank() && attempt == 0) {
                    csrf = respCsrf
                } else {
                    return HttpResp(code, body, respCsrf, cookies)
                }
            } finally {
                conn.disconnect()
            }
        }
        return HttpResp(0, "", null, emptyList())
    }

    fun createQuickLoginCode(): QuickLoginTicket? {
        return try {
            val resp = postJsonWithCsrf("https://apis.roblox.com/auth-token-service/v1/login/create", "{}")
            if (resp.code !in 200..299) return null
            val json = JSONObject(resp.body)
            val code = json.optString("code", "")
            val privateKey = json.optString("privateKey", "")
            if (code.isBlank() || privateKey.isBlank()) return null
            QuickLoginTicket(
                code = code,
                privateKey = privateKey,
                expirationTime = json.optString("expirationTime", ""),
                status = json.optString("status", "Created")
            )
        } catch (_: Exception) {
            null
        }
    }

    fun checkQuickLoginStatus(code: String, privateKey: String): QuickLoginStatus {
        return try {
            val body = JSONObject()
                .put("code", code)
                .put("privateKey", privateKey)
                .toString()
            val resp = postJsonWithCsrf("https://apis.roblox.com/auth-token-service/v1/login/status", body)
            if (resp.code == 400 && resp.body.contains("CodeInvalid", ignoreCase = true)) {
                return QuickLoginStatus("Expired", "")
            }
            if (resp.code !in 200..299) {
                return QuickLoginStatus("Error:${resp.code}", "")
            }
            val json = JSONObject(resp.body)
            QuickLoginStatus(
                status = json.optString("status", "Created"),
                accountName = json.optString("accountName", "")
            )
        } catch (_: Exception) {
            QuickLoginStatus("Error", "")
        }
    }

    fun exchangeQuickLoginForCookie(code: String, privateKey: String): String? {
        return try {
            val body = JSONObject()
                .put("ctype", "AuthToken")
                .put("cvalue", code)
                .put("password", privateKey)
                .toString()
            val resp = postJsonWithCsrf("https://auth.roblox.com/v2/login", body)
            if (resp.code !in 200..299) return null
            resp.setCookies.forEach { header ->
                val part = header.split(";").firstOrNull { it.trim().startsWith(".ROBLOSECURITY=") }
                if (part != null) {
                    return part.trim().removePrefix(".ROBLOSECURITY=")
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    fun cancelQuickLogin(code: String) {
        try {
            val body = JSONObject().put("code", code).toString()
            postJsonWithCsrf("https://apis.roblox.com/auth-token-service/v1/login/cancel", body)
        } catch (_: Exception) {
        }
    }

    fun fetchAuthenticatedUser(rawCookie: String): AuthUser? {
        val cookie = normalizeCookie(rawCookie)
        if (cookie.isBlank()) return null
        val conn = (URL("https://users.roblox.com/v1/users/authenticated").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8000
            readTimeout = 8000
            setRequestProperty("Cookie", ".ROBLOSECURITY=$cookie")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", UA)
        }
        return try {
            if (conn.responseCode in 200..299) {
                val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                val json = JSONObject(body)
                AuthUser(
                    userId = json.optLong("id", 0L),
                    username = json.optString("name", "RobloxUser")
                )
            } else {
                null
            }
        } catch (_: Exception) {
            null
        } finally {
            conn.disconnect()
        }
    }

    fun fetchPresence(userIds: List<Long>, rawCookie: String = ""): Map<Long, PresenceInfo> {
        val validIds = userIds.filter { it > 0L }.distinct()
        if (validIds.isEmpty()) return emptyMap()
        return try {
            val payload = JSONObject().put("userIds", JSONArray(validIds)).toString()
            val resp = postJsonWithCsrf("https://presence.roblox.com/v1/presence/users", payload, rawCookie)
            if (resp.code !in 200..299) return emptyMap()
            val json = JSONObject(resp.body)
            val arr = json.optJSONArray("userPresences") ?: return emptyMap()
            val result = mutableMapOf<Long, PresenceInfo>()
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                val uid = item.optLong("userId", 0L)
                val type = item.optInt("userPresenceType", 0)
                val loc = item.optString("lastLocation", "")
                if (uid > 0L) {
                    result[uid] = PresenceInfo(uid, type, loc)
                }
            }
            result
        } catch (_: Exception) {
            emptyMap()
        }
    }

    fun normalizeCookie(input: String): String {
        return input.trim()
            .removePrefix(".ROBLOSECURITY=")
            .trim()
    }
}
