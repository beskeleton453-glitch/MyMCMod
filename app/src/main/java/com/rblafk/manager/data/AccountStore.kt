package com.rblafk.manager.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray

class AccountStore(context: Context) {

    private val prefs: SharedPreferences = createSecurePrefs(context)

    private fun createSecurePrefs(context: Context): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                context,
                "rbl_afk_secure_prefs",
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (_: Exception) {
            context.getSharedPreferences("rbl_afk_fallback_prefs", Context.MODE_PRIVATE)
        }
    }

    fun getAccounts(): MutableList<RobloxAccount> {
        val raw = prefs.getString(KEY_ACCOUNTS, "[]") ?: "[]"
        val list = mutableListOf<RobloxAccount>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                list.add(RobloxAccount.fromJson(arr.getJSONObject(i)))
            }
        } catch (_: Exception) {
        }
        return list
    }

    fun saveAccounts(accounts: List<RobloxAccount>) {
        val arr = JSONArray()
        accounts.forEach { arr.put(it.toJson()) }
        prefs.edit().putString(KEY_ACCOUNTS, arr.toString()).apply()
    }

    fun upsertAccount(account: RobloxAccount) {
        val list = getAccounts()
        val idx = list.indexOfFirst { it.id == account.id || (account.userId > 0L && it.userId == account.userId) }
        if (idx >= 0) {
            list[idx] = account.copy(id = list[idx].id)
        } else {
            list.add(account)
        }
        saveAccounts(list)
    }

    fun deleteAccount(id: String) {
        saveAccounts(getAccounts().filterNot { it.id == id })
    }

    fun getDefaultPlaceId(): String = prefs.getString(KEY_DEFAULT_PLACE_ID, "") ?: ""
    fun setDefaultPlaceId(placeId: String) = prefs.edit().putString(KEY_DEFAULT_PLACE_ID, placeId.trim()).apply()

    fun getCheckIntervalSeconds(): Int = prefs.getInt(KEY_INTERVAL_SEC, 90).coerceIn(30, 600)
    fun setCheckIntervalSeconds(sec: Int) = prefs.edit().putInt(KEY_INTERVAL_SEC, sec.coerceIn(30, 600)).apply()

    fun getMinFreeRamMb(): Int = prefs.getInt(KEY_MIN_RAM_MB, 500).coerceIn(100, 4096)
    fun setMinFreeRamMb(mb: Int) = prefs.edit().putInt(KEY_MIN_RAM_MB, mb.coerceIn(100, 4096)).apply()

    fun isAutoRejoinEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_REJOIN, true)
    fun setAutoRejoinEnabled(enabled: Boolean) = prefs.edit().putBoolean(KEY_AUTO_REJOIN, enabled).apply()

    companion object {
        private const val KEY_ACCOUNTS = "accounts_json"
        private const val KEY_DEFAULT_PLACE_ID = "default_place_id"
        private const val KEY_INTERVAL_SEC = "check_interval_sec"
        private const val KEY_MIN_RAM_MB = "min_free_ram_mb"
        private const val KEY_AUTO_REJOIN = "auto_rejoin"
    }
}
