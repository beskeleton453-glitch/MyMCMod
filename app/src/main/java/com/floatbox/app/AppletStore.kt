package com.floatbox.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class CustomApplet(
    val id: String,
    val name: String,
    val icon: String,
    val color: String,
    val html: String,
    val sourceType: String = "code",
    val updatedAt: Long = System.currentTimeMillis()
)

object AppletStore {
    private const val PREF_NAME = "floatbox_prefs"
    private const val KEY_APPLETS = "custom_applets_json"
    private const val KEY_DATA_PREFIX = "kv_"

    const val KEY_AUTO_DOCK_SEC = "auto_dock_sec"
    const val KEY_BUBBLE_SIZE_DP = "bubble_size_dp"
    const val KEY_WINDOW_ALPHA = "window_alpha"
    const val KEY_AUTO_MIN_WINDOWS = "auto_min_windows"
    const val KEY_BLUE_FILTER_ON = "blue_filter_on"
    const val KEY_BLUE_FILTER_ALPHA = "blue_filter_alpha"
    const val KEY_BLUE_FILTER_WARMTH = "blue_filter_warmth"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    fun getAutoDockSec(context: Context): Int = prefs(context).getInt(KEY_AUTO_DOCK_SEC, 10)
    fun setAutoDockSec(context: Context, sec: Int) {
        prefs(context).edit().putInt(KEY_AUTO_DOCK_SEC, sec.coerceIn(0, 120)).apply()
    }

    fun getBubbleSizeDp(context: Context): Int = prefs(context).getInt(KEY_BUBBLE_SIZE_DP, 44)
    fun setBubbleSizeDp(context: Context, dp: Int) {
        prefs(context).edit().putInt(KEY_BUBBLE_SIZE_DP, dp.coerceIn(32, 64)).apply()
    }

    fun getWindowAlpha(context: Context): Float = prefs(context).getFloat(KEY_WINDOW_ALPHA, 0.97f)
    fun setWindowAlpha(context: Context, alpha: Float) {
        prefs(context).edit().putFloat(KEY_WINDOW_ALPHA, alpha.coerceIn(0.45f, 1.0f)).apply()
    }

    fun isAutoMinWindows(context: Context): Boolean = prefs(context).getBoolean(KEY_AUTO_MIN_WINDOWS, false)
    fun setAutoMinWindows(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_AUTO_MIN_WINDOWS, enabled).apply()
    }

    fun saveKV(context: Context, key: String, value: String) {
        prefs(context).edit().putString(KEY_DATA_PREFIX + key, value).apply()
    }

    fun loadKV(context: Context, key: String): String =
        prefs(context).getString(KEY_DATA_PREFIX + key, "") ?: ""

    fun listApplets(context: Context): List<CustomApplet> {
        val raw = prefs(context).getString(KEY_APPLETS, "[]") ?: "[]"
        val out = mutableListOf<CustomApplet>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                out.add(
                    CustomApplet(
                        id = o.optString("id"),
                        name = o.optString("name", "Custom App"),
                        icon = o.optString("icon", "🧩"),
                        color = o.optString("color", "#38BDF8"),
                        html = o.optString("html", ""),
                        sourceType = o.optString("sourceType", "code"),
                        updatedAt = o.optLong("updatedAt", 0L)
                    )
                )
            }
        } catch (_: Exception) {
        }
        return out.sortedByDescending { it.updatedAt }
    }

    fun getApplet(context: Context, id: String): CustomApplet? =
        listApplets(context).firstOrNull { it.id == id }

    fun saveApplet(context: Context, applet: CustomApplet) {
        val list = listApplets(context).filterNot { it.id == applet.id }.toMutableList()
        list.add(0, applet)
        persistApplets(context, list)
    }

    fun deleteApplet(context: Context, id: String): Boolean {
        val before = listApplets(context)
        val after = before.filterNot { it.id == id }
        if (before.size != after.size) {
            persistApplets(context, after)
            val pluginDir = File(context.filesDir, "plugins/$id")
            if (pluginDir.exists()) pluginDir.deleteRecursively()
            return true
        }
        return false
    }

    fun appletsToJsonArray(context: Context): String {
        val arr = JSONArray()
        for (a in listApplets(context)) {
            arr.put(
                JSONObject().apply {
                    put("id", a.id)
                    put("name", a.name)
                    put("icon", a.icon)
                    put("color", a.color)
                    put("html", a.html)
                    put("sourceType", a.sourceType)
                    put("updatedAt", a.updatedAt)
                }
            )
        }
        return arr.toString()
    }

    private fun persistApplets(context: Context, list: List<CustomApplet>) {
        val arr = JSONArray()
        for (a in list) {
            arr.put(
                JSONObject().apply {
                    put("id", a.id)
                    put("name", a.name)
                    put("icon", a.icon)
                    put("color", a.color)
                    put("html", a.html)
                    put("sourceType", a.sourceType)
                    put("updatedAt", a.updatedAt)
                }
            )
        }
        prefs(context).edit().putString(KEY_APPLETS, arr.toString()).apply()
    }
}
