package com.floatbox.app

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.zip.ZipInputStream

object FileImportHelper {

    data class ImportResult(
        val ok: Boolean,
        val message: String,
        val appIdToOpen: String? = null,
        val titleToOpen: String? = null,
        val payloadJson: String? = null
    )

    private fun getFileName(context: Context, uri: Uri): String {
        var name = "imported_file"
        try {
            context.contentResolver.query(uri, null, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) name = c.getString(idx) ?: name
                }
            }
        } catch (_: Exception) {
        }
        return name
    }

    fun handleImport(context: Context, uri: Uri): ImportResult {
        val fileName = getFileName(context, uri)
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "zip" -> importZipPlugin(context, uri, fileName)
            "apk" -> inspectApk(context, uri, fileName)
            "html", "htm" -> importHtmlApplet(context, uri, fileName)
            "js" -> importJsApplet(context, uri, fileName)
            "txt", "md", "json", "xml", "csv", "log", "sh", "py", "css" ->
                importTextFile(context, uri, fileName)
            else -> importTextFile(context, uri, fileName)
        }
    }

    private fun importZipPlugin(context: Context, uri: Uri, fileName: String): ImportResult {
        return try {
            val id = "zip_" + UUID.randomUUID().toString().take(8)
            val targetDir = File(context.filesDir, "plugins/$id").apply { mkdirs() }
            var foundHtml: File? = null
            var foundText: File? = null
            var foundJs: File? = null
            var manifestJson: JSONObject? = null
            var entryCount = 0

            context.contentResolver.openInputStream(uri)?.use { input ->
                ZipInputStream(input).use { zis ->
                    var entry = zis.nextEntry
                    while (entry != null && entryCount < 200) {
                        val safeName = entry.name.replace("..", "")
                        val outFile = File(targetDir, safeName)
                        if (entry.isDirectory) {
                            outFile.mkdirs()
                        } else {
                            outFile.parentFile?.mkdirs()
                            FileOutputStream(outFile).use { fos ->
                                zis.copyTo(fos)
                            }
                            entryCount++
                            val lower = outFile.name.lowercase()
                            if (lower == "manifest.json") {
                                runCatching { manifestJson = JSONObject(outFile.readText()) }
                            } else if (lower == "index.html" || (foundHtml == null && (lower.endsWith(".html") || lower.endsWith(".htm")))) {
                                foundHtml = outFile
                            } else if (foundJs == null && lower.endsWith(".js")) {
                                foundJs = outFile
                            } else if (foundText == null && (lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".json"))) {
                                foundText = outFile
                            }
                        }
                        zis.closeEntry()
                        entry = zis.nextEntry
                    }
                }
            }

            val baseTitle = manifestJson?.optString("name")?.ifBlank { null }
                ?: fileName.substringBeforeLast('.')
            val icon = manifestJson?.optString("icon")?.ifBlank { null } ?: "📦"
            val color = manifestJson?.optString("color")?.ifBlank { null } ?: "#F59E0B"

            val htmlContent = when {
                foundHtml != null -> foundHtml!!.readText()
                foundJs != null -> wrapJsAsHtml(baseTitle, foundJs!!.readText())
                foundText != null -> wrapTextViewerHtml(baseTitle, foundText!!.readText())
                else -> wrapTextViewerHtml(
                    baseTitle,
                    "Đã giải nén $entryCount tệp từ $fileName vào:\n${targetDir.absolutePath}\n\n" +
                        targetDir.walkTopDown().filter { it.isFile }.take(50)
                            .joinToString("\n") { "• ${it.relativeTo(targetDir).path} (${it.length()} B)" }
                )
            }

            val applet = CustomApplet(
                id = id,
                name = baseTitle,
                icon = icon,
                color = color,
                html = htmlContent,
                sourceType = "zip"
            )
            AppletStore.saveApplet(context, applet)
            ImportResult(
                ok = true,
                message = "Đã nhập plugin ZIP '$baseTitle' ($entryCount tệp)!",
                appIdToOpen = "custom:$id",
                titleToOpen = baseTitle
            )
        } catch (e: Exception) {
            ImportResult(false, "Lỗi đọc ZIP: ${e.message}")
        }
    }

    private fun inspectApk(context: Context, uri: Uri, fileName: String): ImportResult {
        return try {
            val cacheDir = File(context.cacheDir, "imported_apks").apply { mkdirs() }
            val safeFile = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val dest = File(cacheDir, safeFile)
            context.contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(dest).use { output -> input.copyTo(output) }
            }

            val pm = context.packageManager
            val flags = PackageManager.GET_PERMISSIONS
            val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageArchiveInfo(dest.absolutePath, PackageManager.PackageInfoFlags.of(flags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageArchiveInfo(dest.absolutePath, flags)
            }

            val appName = pkgInfo?.applicationInfo?.let {
                it.sourceDir = dest.absolutePath
                it.publicSourceDir = dest.absolutePath
                pm.getApplicationLabel(it).toString()
            } ?: fileName.substringBeforeLast('.')

            val perms = JSONArray()
            pkgInfo?.requestedPermissions?.take(40)?.forEach { perms.put(it) }

            val versionName = pkgInfo?.versionName ?: "?"
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo?.longVersionCode ?: 0L
            } else {
                @Suppress("DEPRECATION")
                (pkgInfo?.versionCode ?: 0).toLong()
            }

            val infoJson = JSONObject().apply {
                put("fileName", fileName)
                put("path", dest.absolutePath)
                put("sizeBytes", dest.length())
                put("appName", appName)
                put("packageName", pkgInfo?.packageName ?: "Không xác định")
                put("versionName", versionName)
                put("versionCode", versionCode)
                put("permissions", perms)
            }

            AppletStore.saveKV(context, "last_apk_info", infoJson.toString())
            ImportResult(
                ok = true,
                message = "Đã phân tích APK: $appName ($versionName)",
                appIdToOpen = "apk_inspector",
                titleToOpen = "Kiểm tra APK",
                payloadJson = infoJson.toString()
            )
        } catch (e: Exception) {
            ImportResult(false, "Lỗi đọc APK: ${e.message}")
        }
    }

    private fun importHtmlApplet(context: Context, uri: Uri, fileName: String): ImportResult {
        return try {
            val content = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() } ?: ""
            val title = fileName.substringBeforeLast('.')
            val id = "html_" + UUID.randomUUID().toString().take(8)
            AppletStore.saveApplet(
                context,
                CustomApplet(id = id, name = title, icon = "🌐", color = "#06B6D4", html = content, sourceType = "html")
            )
            ImportResult(true, "Đã thêm applet HTML '$title'!", "custom:$id", title)
        } catch (e: Exception) {
            ImportResult(false, "Lỗi nhập HTML: ${e.message}")
        }
    }

    private fun importJsApplet(context: Context, uri: Uri, fileName: String): ImportResult {
        return try {
            val js = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() } ?: ""
            val title = fileName.substringBeforeLast('.')
            val id = "js_" + UUID.randomUUID().toString().take(8)
            AppletStore.saveApplet(
                context,
                CustomApplet(
                    id = id,
                    name = title,
                    icon = "⚡",
                    color = "#EAB308",
                    html = wrapJsAsHtml(title, js),
                    sourceType = "js"
                )
            )
            ImportResult(true, "Đã thêm script JS '$title'!", "custom:$id", title)
        } catch (e: Exception) {
            ImportResult(false, "Lỗi nhập JS: ${e.message}")
        }
    }

    private fun importTextFile(context: Context, uri: Uri, fileName: String): ImportResult {
        return try {
            val text = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() } ?: ""
            val preview = JSONObject().apply {
                put("fileName", fileName)
                put("content", text.take(200_000))
                put("size", text.length)
            }
            AppletStore.saveKV(context, "last_imported_text", preview.toString())
            ImportResult(true, "Đã mở tệp '$fileName'!", "text_editor", fileName)
        } catch (e: Exception) {
            ImportResult(false, "Lỗi đọc tệp: ${e.message}")
        }
    }

    fun installApkFile(context: Context, path: String): Boolean {
        return try {
            val file = File(path)
            if (!file.exists()) return false
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun wrapJsAsHtml(title: String, jsCode: String): String {
        val escapedTitle = title.replace("<", "&lt;").replace(">", "&gt;")
        return """
<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin:0; padding:12px; font-family:system-ui,sans-serif; background:#0F172A; color:#F8FAFC; font-size:13px; }
  h3 { margin:0 0 8px; color:#38BDF8; font-size:15px; }
  #out { background:#020617; border:1px solid #334155; border-radius:8px; padding:10px; min-height:120px; white-space:pre-wrap; font-family:monospace; color:#A7F3D0; overflow:auto; }
  button { margin-top:8px; background:#0284C7; color:#fff; border:none; border-radius:8px; padding:8px 14px; font-weight:600; }
</style>
</head>
<body>
<h3>⚡ $escapedTitle</h3>
<div id="out">Đang chạy script...</div>
<button onclick="run()">Chạy lại</button>
<script>
function log(m) {
  const el = document.getElementById('out');
  el.textContent += (el.textContent ? '\n' : '') + (typeof m === 'object' ? JSON.stringify(m, null, 2) : String(m));
}
function run() {
  document.getElementById('out').textContent = '';
  try {
    $jsCode
  } catch (e) {
    log('ERR: ' + e.message);
  }
}
run();
</script>
</body>
</html>
""".trimIndent()
    }

    private fun wrapTextViewerHtml(title: String, text: String): String {
        val b64 = Base64.encodeToString(text.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val escapedTitle = title.replace("<", "&lt;").replace(">", "&gt;")
        return """
<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin:0; padding:12px; font-family:system-ui,sans-serif; background:#0F172A; color:#E2E8F0; }
  h3 { margin:0 0 8px; color:#38BDF8; font-size:14px; }
  pre { margin:0; white-space:pre-wrap; word-break:break-word; font-family:monospace; font-size:12px; background:#020617; padding:10px; border-radius:8px; border:1px solid #334155; }
</style>
</head>
<body>
<h3>📄 $escapedTitle</h3>
<pre id="c"></pre>
<script>
document.getElementById('c').textContent = decodeURIComponent(escape(atob('$b64')));
</script>
</body>
</html>
""".trimIndent()
    }
}
