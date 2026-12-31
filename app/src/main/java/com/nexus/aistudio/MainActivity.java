package com.nexus.aistudio;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.OpenableColumns;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int STORAGE_PERM_REQ = 1002;
    private static final int NATIVE_PICK_ZIP_REQ = 1003;
    private String pendingPickTarget = "edit";
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new NexusFSBridge(), "NexusFS");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                // Force */* so Android never greys out .zip, .jar, .cfg, .dex, .so, etc.
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Chọn tệp"), FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.evaluateJavascript("if(window.onNexusResume)window.onNexusResume();", null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == NATIVE_PICK_ZIP_REQ && resultCode == RESULT_OK && data != null && data.getData() != null) {
            final Uri uri = data.getData();
            final String target = pendingPickTarget;
            new Thread(() -> {
                try {
                    String displayName = "archive.apk";
                    try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
                        if (c != null && c.moveToFirst()) {
                            int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                            if (idx >= 0) displayName = c.getString(idx);
                        }
                    }
                    File cacheFile = new File(getCacheDir(), "picked_" + displayName.replaceAll("[^a-zA-Z0-9._-]", "_"));
                    try (InputStream is = getContentResolver().openInputStream(uri);
                         FileOutputStream fos = new FileOutputStream(cacheFile)) {
                        byte[] buf = new byte[65536];
                        int r;
                        while ((r = is.read(buf)) != -1) {
                            fos.write(buf, 0, r);
                        }
                    }
                    final String safePath = JSONObject.quote(cacheFile.getAbsolutePath());
                    final String safeName = JSONObject.quote(displayName);
                    final long size = cacheFile.length();
                    runOnUiThread(() -> webView.evaluateJavascript(
                        "if(window.onNativeFilePicked)window.onNativeFilePicked(" + safePath + "," + safeName + "," + size + "," + JSONObject.quote(target) + ");",
                        null
                    ));
                } catch (Exception e) {
                    final String msg = JSONObject.quote(e.getMessage() != null ? e.getMessage() : "Lỗi đọc tệp");
                    runOnUiThread(() -> webView.evaluateJavascript(
                        "if(window.onNativeFilePickError)window.onNativeFilePickError(" + msg + ");",
                        null
                    ));
                }
            }).start();
            return;
        }
        if (requestCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    results = new Uri[clipData.getItemCount()];
                    for (int i = 0; i < clipData.getItemCount(); i++) {
                        results[i] = clipData.getItemAt(i).getUri();
                    }
                } else if (data.getDataString() != null) {
                    results = new Uri[]{Uri.parse(data.getDataString())};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private static class CountingOutputStream extends FilterOutputStream {
        long count = 0L;

        CountingOutputStream(OutputStream out) {
            super(out);
        }

        @Override
        public void write(int b) throws IOException {
            out.write(b);
            count++;
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            out.write(b, off, len);
            count += len;
        }
    }

    public class NexusFSBridge {
        @JavascriptInterface
        public boolean hasStoragePermission() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return Environment.isExternalStorageManager();
            }
            return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestStoragePermission() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    try {
                        Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Exception e) {
                        Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                        startActivity(intent);
                    }
                } else {
                    requestPermissions(new String[]{
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                    }, STORAGE_PERM_REQ);
                }
            });
        }


        @JavascriptInterface
        public void pickFileNative(String target) {
            pendingPickTarget = target != null ? target : "edit";
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "Chọn tệp"), NATIVE_PICK_ZIP_REQ);
                } catch (Exception e) {
                    webView.evaluateJavascript("if(window.onNativeFilePickError)window.onNativeFilePickError('Không mở được bộ chọn tệp');", null);
                }
            });
        }

        @JavascriptInterface
        public String getRootPath() {
            return Environment.getExternalStorageDirectory().getAbsolutePath();
        }

        @JavascriptInterface
        public String listDir(String path) {
            JSONObject res = new JSONObject();
            try {
                File dir = new File(path);
                if (!dir.exists() || !dir.isDirectory()) {
                    res.put("ok", false);
                    res.put("error", "Không mở được thư mục: " + path);
                    return res.toString();
                }
                File[] list = dir.listFiles();
                JSONArray items = new JSONArray();
                if (list != null) {
                    for (File f : list) {
                        JSONObject o = new JSONObject();
                        o.put("name", f.getName());
                        o.put("path", f.getAbsolutePath());
                        o.put("isDir", f.isDirectory());
                        o.put("size", f.isDirectory() ? 0 : f.length());
                        o.put("mtime", f.lastModified());
                        items.put(o);
                    }
                }
                res.put("ok", true);
                res.put("path", dir.getAbsolutePath());
                res.put("items", items);
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage());
                } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String readText(String path) {
            try {
                File f = new File(path);
                long max = Math.min(f.length(), 2 * 1024 * 1024);
                byte[] buf = new byte[(int) max];
                try (FileInputStream fis = new FileInputStream(f)) {
                    int read = 0;
                    while (read < buf.length) {
                        int r = fis.read(buf, read, buf.length - read);
                        if (r <= 0) break;
                        read += r;
                    }
                    return new String(buf, 0, read, StandardCharsets.UTF_8);
                }
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String readFileBase64(String path) {
            try {
                File f = new File(path);
                if (f.length() > 120L * 1024L * 1024L) {
                    return "";
                }
                try (FileInputStream fis = new FileInputStream(f);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] tmp = new byte[16384];
                    int r;
                    while ((r = fis.read(tmp)) != -1) {
                        bos.write(tmp, 0, r);
                    }
                    return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Exception e) {
                return "";
            }
        }


        @JavascriptInterface
        public String listZipEntries(String zipPath) {
            JSONObject res = new JSONObject();
            try (ZipFile zf = new ZipFile(zipPath)) {
                JSONArray items = new JSONArray();
                Enumeration<? extends ZipEntry> entries = zf.entries();
                int count = 0;
                while (entries.hasMoreElements() && count < 4000) {
                    ZipEntry e = entries.nextElement();
                    if (e.isDirectory()) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", e.getName());
                    o.put("size", Math.max(0, e.getSize()));
                    items.put(o);
                    count++;
                }
                res.put("ok", true);
                res.put("count", count);
                res.put("items", items);
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage());
                } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String readZipEntryBase64(String zipPath, String entryName) {
            try (ZipFile zf = new ZipFile(zipPath)) {
                ZipEntry e = zf.getEntry(entryName);
                if (e == null) return "";
                try (InputStream is = zf.getInputStream(e);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16384];
                    int r;
                    int total = 0;
                    int maxBytes = 10 * 1024 * 1024; // 10MB cap per single entry
                    while ((r = is.read(buf)) != -1 && total < maxBytes) {
                        bos.write(buf, 0, r);
                        total += r;
                    }
                    return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String verifyApk(String apkPath) {
            return ApkValidatorAndSigner.verifyApk(new File(apkPath)).toString();
        }

        @JavascriptInterface
        public String signApkDebug(String srcApkPath, String outApkPath) {
            File src = new File(srcApkPath);
            File dst = new File(outApkPath);
            JSONObject signRes = ApkValidatorAndSigner.signApkWithDebugKey(MainActivity.this, src, dst);
            try {
                if (signRes.optBoolean("ok", false)) {
                    signRes.put("verification", ApkValidatorAndSigner.verifyApk(dst));
                }
            } catch (Exception ignored) {}
            return signRes.toString();
        }

        private boolean isBinaryAndroidXmlOrArsc(byte[] data) {
            if (data == null || data.length < 4) return false;
            boolean isAxml = (data[0] == 0x03 && data[1] == 0x00 && data[2] == 0x08 && data[3] == 0x00);
            boolean isArsc = (data[0] == 0x02 && data[1] == 0x00 && data[2] == 0x0C && data[3] == 0x00);
            return isAxml || isArsc;
        }

        private byte[] readAllBytes(InputStream is, byte[] buf) throws Exception {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            int r;
            while ((r = is.read(buf)) != -1) {
                bos.write(buf, 0, r);
            }
            return bos.toByteArray();
        }

        private long computeCrc32(byte[] data) {
            CRC32 crc = new CRC32();
            crc.update(data);
            return crc.getValue();
        }

        private byte[] padExtraForAlignment(byte[] existingExtra, long currentOffset, int nameByteLen, int alignment) {
            if (alignment <= 1) return existingExtra;
            int existingLen = existingExtra != null ? existingExtra.length : 0;
            long dataOffset = currentOffset + 30L + nameByteLen + existingLen;
            int pad = (int) ((alignment - (dataOffset % alignment)) % alignment);
            if (pad == 0) return existingExtra;
            byte[] padded = new byte[existingLen + pad];
            if (existingLen > 0) {
                System.arraycopy(existingExtra, 0, padded, 0, existingLen);
            }
            return padded;
        }

        private String applySurgicalOp(String text, JSONObject pObj) throws Exception {
            String action = pObj.optString("action", "replace").toLowerCase();
            String find = pObj.has("find") && !pObj.isNull("find") ? pObj.optString("find", "") : "";
            String content = pObj.optString("content", "");
            boolean replaceAll = pObj.optBoolean("replace_all", false);
            if ("prepend".equals(action)) return content + text;
            if ("append".equals(action)) return text + content;
            if ("replace_text".equals(action)) {
                if (find.isEmpty()) throw new Exception("Thiếu chuỗi 'find' cho replace_text");
                return replaceAll ? text.replace(find, content) : text.replaceFirst(java.util.regex.Pattern.quote(find), java.util.regex.Matcher.quoteReplacement(content));
            }
            if ("regex_replace".equals(action)) {
                if (find.isEmpty()) throw new Exception("Thiếu 'find' cho regex_replace");
                int flags = 0;
                String fStr = pObj.optString("flags", "g");
                if (fStr.contains("i")) flags |= java.util.regex.Pattern.CASE_INSENSITIVE;
                if (fStr.contains("m")) flags |= java.util.regex.Pattern.MULTILINE;
                if (fStr.contains("s")) flags |= java.util.regex.Pattern.DOTALL;
                java.util.regex.Pattern pat = java.util.regex.Pattern.compile(find, flags);
                java.util.regex.Matcher m = pat.matcher(text);
                return fStr.contains("g") || replaceAll ? m.replaceAll(content) : m.replaceFirst(content);
            }
            if ("insert_before".equals(action)) {
                if (find.isEmpty()) throw new Exception("Thiếu chuỗi mốc 'find' cho insert_before");
                int idx = text.indexOf(find);
                if (idx < 0) throw new Exception("Không tìm thấy mốc insert_before: " + find.substring(0, Math.min(40, find.length())));
                return text.substring(0, idx) + content + text.substring(idx);
            }
            if ("insert_after".equals(action)) {
                if (find.isEmpty()) throw new Exception("Thiếu chuỗi mốc 'find' cho insert_after");
                int idx = text.indexOf(find);
                if (idx < 0) throw new Exception("Không tìm thấy mốc insert_after: " + find.substring(0, Math.min(40, find.length())));
                int end = idx + find.length();
                return text.substring(0, end) + content + text.substring(end);
            }
            if ("edit_lines".equals(action)) {
                String[] linesArr = text.split("\n", -1);
                java.util.List<String> list = new java.util.ArrayList<>(java.util.Arrays.asList(linesArr));
                int startLine = Math.max(1, pObj.optInt("start_line", 1));
                int endLine = Math.max(startLine, pObj.optInt("end_line", startLine));
                int s0 = Math.min(startLine - 1, list.size());
                int e0 = Math.min(endLine, list.size());
                for (int k = e0 - 1; k >= s0; k--) list.remove(k);
                String[] ins = content.isEmpty() ? new String[0] : content.split("\n", -1);
                for (int k = 0; k < ins.length; k++) list.add(s0 + k, ins[k]);
                return String.join("\n", list);
            }
            return text;
        }

        private boolean isSurgicalAction(String action) {
            if (action == null) return false;
            String a = action.toLowerCase();
            return a.equals("replace_text") || a.equals("regex_replace") || a.equals("insert_before")
                    || a.equals("insert_after") || a.equals("prepend") || a.equals("append") || a.equals("edit_lines");
        }

        @JavascriptInterface
        public String patchZip(String srcZipPath, String outFileName, String patchesJson) {
            JSONObject res = new JSONObject();
            int replaced = 0, surgical = 0, added = 0, deleted = 0, skipped = 0;
            JSONArray warnings = new JSONArray();
            boolean signedOk = false;
            try {
                JSONArray arr = new JSONArray(patchesJson);
                Map<String, JSONObject> replaceOrAdd = new HashMap<>();
                Map<String, java.util.List<JSONObject>> surgicalOps = new HashMap<>();
                Map<String, String> toRename = new HashMap<>();
                Set<String> toDelete = new HashSet<>();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.getJSONObject(i);
                    String path = o.optString("path", "").replaceAll("^/+", "");
                    String action = o.optString("action", "replace");
                    if (path.isEmpty()) continue;
                    if ("rename".equalsIgnoreCase(action)) {
                        String newPath = o.optString("new_path", "").replaceAll("^/+", "");
                        if (!newPath.isEmpty()) toRename.put(path, newPath);
                    } else if ("delete".equalsIgnoreCase(action)) {
                        toDelete.add(path);
                        replaceOrAdd.remove(path);
                        surgicalOps.remove(path);
                    } else if (isSurgicalAction(action)) {
                        toDelete.remove(path);
                        java.util.List<JSONObject> ops = surgicalOps.containsKey(path) ? surgicalOps.get(path) : new java.util.ArrayList<>();
                        ops.add(o);
                        surgicalOps.put(path, ops);
                    } else {
                        toDelete.remove(path);
                        replaceOrAdd.put(path, o);
                    }
                }
                File outDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!outDir.exists()) outDir.mkdirs();
                String safeName = (outFileName != null && !outFileName.isEmpty() ? outFileName : "patched.zip").replaceAll("[^a-zA-Z0-9._-]", "_");
                boolean isApk = safeName.toLowerCase().endsWith(".apk");
                File outFile = new File(outDir, safeName);
                File tmpFile = new File(getCacheDir(), "tmp_" + safeName);
                File signedTmpFile = new File(getCacheDir(), "signed_" + safeName);

                Set<String> written = new HashSet<>();
                byte[] buf = new byte[32768];
                try (ZipFile zf = new ZipFile(srcZipPath);
                     FileOutputStream fos = new FileOutputStream(tmpFile);
                     CountingOutputStream cos = new CountingOutputStream(fos);
                     ZipOutputStream zos = new ZipOutputStream(cos)) {
                    Enumeration<? extends ZipEntry> entries = zf.entries();
                    while (entries.hasMoreElements()) {
                        ZipEntry e = entries.nextElement();
                        String name = e.getName();
                        if (toDelete.contains(name)) {
                            deleted++;
                            continue;
                        }
                        byte[] baseData = null;
                        boolean wasReplaced = false;
                        if (replaceOrAdd.containsKey(name)) {
                            JSONObject pObj = replaceOrAdd.get(name);
                            String enc = pObj.optString("encoding", "utf8");
                            String content = pObj.optString("content", "");
                            byte[] newData = "base64".equalsIgnoreCase(enc)
                                    ? Base64.decode(content, Base64.DEFAULT)
                                    : content.getBytes(StandardCharsets.UTF_8);
                            boolean allowShrink = pObj.optBoolean("allow_shrink", false);
                            byte[] origData = new byte[0];
                            if (!e.isDirectory()) {
                                try (InputStream is = zf.getInputStream(e)) {
                                    origData = readAllBytes(is, buf);
                                }
                            }
                            if (isBinaryAndroidXmlOrArsc(origData) && !isBinaryAndroidXmlOrArsc(newData)) {
                                warnings.put("CHẶN LỖI CÚ PHÁP: " + name + " là file nhị phân (AXML/ARSC), không thể ghi đè bằng văn bản thuần.");
                                baseData = origData;
                                skipped++;
                            } else if (origData.length > 4096 && newData.length < (long)(origData.length * 0.7) && !allowShrink) {
                                warnings.put("CHẶN GIẢM DUNG LƯỢNG: " + name + " (" + origData.length + "B -> " + newData.length + "B). Giữ nguyên file gốc.");
                                baseData = origData;
                                skipped++;
                            } else {
                                baseData = newData;
                                wasReplaced = true;
                            }
                            written.add(name);
                        }
                        if (surgicalOps.containsKey(name)) {
                            if (baseData == null && !e.isDirectory()) {
                                try (InputStream is = zf.getInputStream(e)) {
                                    baseData = readAllBytes(is, buf);
                                }
                            }
                            if (isBinaryAndroidXmlOrArsc(baseData)) {
                                warnings.put("CHẶN LỖI CÚ PHÁP: " + name + " là file nhị phân (AXML/ARSC), bỏ qua vá văn bản.");
                                skipped++;
                            } else {
                                String text = baseData != null ? new String(baseData, StandardCharsets.UTF_8) : "";
                                for (JSONObject op : surgicalOps.get(name)) {
                                    try {
                                        text = applySurgicalOp(text, op);
                                        surgical++;
                                    } catch (Exception opErr) {
                                        warnings.put("Lỗi vá phẫu thuật " + name + ": " + opErr.getMessage());
                                    }
                                }
                                baseData = text.getBytes(StandardCharsets.UTF_8);
                            }
                            written.add(name);
                        }

                        String targetName = toRename.containsKey(name) ? toRename.get(name) : name;
                        boolean isDir = e.isDirectory();
                        int targetMethod = e.getMethod();
                        boolean forceStored = !isDir && ("resources.arsc".equals(targetName) || (targetName.startsWith("lib/") && targetName.endsWith(".so") && targetMethod == ZipEntry.STORED));
                        if (forceStored) {
                            targetMethod = ZipEntry.STORED;
                        }

                        if (isDir) {
                            ZipEntry dirEntry = new ZipEntry(targetName);
                            if (e.getTime() > 0) dirEntry.setTime(e.getTime());
                            zos.putNextEntry(dirEntry);
                            zos.closeEntry();
                        } else if (targetMethod == ZipEntry.STORED) {
                            byte[] storedData = baseData;
                            if (storedData == null) {
                                try (InputStream is = zf.getInputStream(e)) {
                                    storedData = readAllBytes(is, buf);
                                }
                            }
                            ZipEntry newEntry = new ZipEntry(targetName);
                            newEntry.setMethod(ZipEntry.STORED);
                            newEntry.setSize(storedData.length);
                            newEntry.setCompressedSize(storedData.length);
                            newEntry.setCrc(computeCrc32(storedData));
                            if (e.getTime() > 0) newEntry.setTime(e.getTime());
                            int align = (targetName.startsWith("lib/") && targetName.endsWith(".so")) ? 4096 : 4;
                            zos.flush();
                            int nameLen = targetName.getBytes(StandardCharsets.UTF_8).length;
                            byte[] alignedExtra = padExtraForAlignment(e.getExtra(), cos.count, nameLen, align);
                            if (alignedExtra != null && alignedExtra.length > 0) {
                                newEntry.setExtra(alignedExtra);
                            }
                            zos.putNextEntry(newEntry);
                            zos.write(storedData);
                            zos.closeEntry();
                            if (wasReplaced) replaced++;
                        } else {
                            ZipEntry newEntry = new ZipEntry(targetName);
                            newEntry.setMethod(ZipEntry.DEFLATED);
                            if (e.getTime() > 0) newEntry.setTime(e.getTime());
                            zos.putNextEntry(newEntry);
                            if (baseData != null) {
                                zos.write(baseData);
                                if (wasReplaced) replaced++;
                            } else {
                                try (InputStream is = zf.getInputStream(e)) {
                                    int r;
                                    while ((r = is.read(buf)) != -1) zos.write(buf, 0, r);
                                }
                            }
                            zos.closeEntry();
                        }
                    }
                    for (Map.Entry<String, JSONObject> entry : replaceOrAdd.entrySet()) {
                        if (written.contains(entry.getKey())) continue;
                        JSONObject pObj = entry.getValue();
                        String enc = pObj.optString("encoding", "utf8");
                        String content = pObj.optString("content", "");
                        byte[] data = "base64".equalsIgnoreCase(enc)
                                ? Base64.decode(content, Base64.DEFAULT)
                                : content.getBytes(StandardCharsets.UTF_8);
                        ZipEntry newEntry = new ZipEntry(entry.getKey());
                        newEntry.setMethod(ZipEntry.DEFLATED);
                        zos.putNextEntry(newEntry);
                        zos.write(data);
                        zos.closeEntry();
                        added++;
                    }
                }
                try (ZipFile verifyZf = new ZipFile(tmpFile)) {
                    if (verifyZf.size() == 0) {
                        throw new Exception("File sau khi vá bị rỗng");
                    }
                }

                File finalSource = tmpFile;
                if (isApk) {
                    JSONObject signRes = ApkValidatorAndSigner.signApkWithDebugKey(MainActivity.this, tmpFile, signedTmpFile);
                    if (signRes.optBoolean("ok", false)) {
                        finalSource = signedTmpFile;
                        signedOk = true;
                    } else {
                        warnings.put("Không tự ký được APK: " + signRes.optString("error", "unknown"));
                    }
                }

                if (!copyRecursive(finalSource, outFile)) {
                    throw new Exception("Không lưu được file ra thư mục Download");
                }
                tmpFile.delete();
                if (signedTmpFile.exists()) signedTmpFile.delete();

                JSONObject verification = null;
                if (isApk) {
                    verification = ApkValidatorAndSigner.verifyApk(outFile);
                    JSONArray vWarnings = verification.optJSONArray("warnings");
                    if (vWarnings != null) {
                        for (int wi = 0; wi < vWarnings.length(); wi++) {
                            warnings.put(vWarnings.getString(wi));
                        }
                    }
                    JSONArray vErrors = verification.optJSONArray("errors");
                    if (vErrors != null) {
                        for (int ei = 0; ei < vErrors.length(); ei++) {
                            warnings.put("LỖI KIỂM TRA APK: " + vErrors.getString(ei));
                        }
                    }
                }

                res.put("ok", true);
                res.put("path", outFile.getAbsolutePath());
                res.put("signed", signedOk);
                res.put("replaced", replaced);
                res.put("surgical", surgical);
                res.put("added", added);
                res.put("deleted", deleted);
                res.put("skipped", skipped);
                res.put("warnings", warnings);
                if (verification != null) {
                    res.put("verification", verification);
                }
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage() != null ? e.getMessage() : "Lỗi vá tệp nén");
                } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String extractZip(String zipPath, String destDirPath) {
            JSONObject res = new JSONObject();
            int count = 0;
            try {
                File destDir = new File(destDirPath);
                if (!destDir.exists()) destDir.mkdirs();
                String canonicalDest = destDir.getCanonicalPath() + File.separator;
                try (ZipFile zf = new ZipFile(zipPath)) {
                    Enumeration<? extends ZipEntry> entries = zf.entries();
                    byte[] buf = new byte[16384];
                    while (entries.hasMoreElements()) {
                        ZipEntry e = entries.nextElement();
                        File outFile = new File(destDir, e.getName());
                        String canonicalOut = outFile.getCanonicalPath();
                        if (!canonicalOut.startsWith(canonicalDest) && !canonicalOut.equals(destDir.getCanonicalPath())) {
                            continue; // skip ZipSlip
                        }
                        if (e.isDirectory()) {
                            outFile.mkdirs();
                        } else {
                            File parent = outFile.getParentFile();
                            if (parent != null && !parent.exists()) parent.mkdirs();
                            try (InputStream is = zf.getInputStream(e);
                                 FileOutputStream fos = new FileOutputStream(outFile)) {
                                int r;
                                while ((r = is.read(buf)) != -1) {
                                    fos.write(buf, 0, r);
                                }
                            }
                            count++;
                        }
                    }
                }
                res.put("ok", true);
                res.put("count", count);
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage());
                } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String createZip(String srcPathsJson, String destZipPath) {
            JSONObject res = new JSONObject();
            int count = 0;
            try {
                JSONArray arr = new JSONArray(srcPathsJson);
                File destFile = new File(destZipPath);
                File parent = destFile.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(destFile))) {
                    byte[] buf = new byte[16384];
                    for (int i = 0; i < arr.length(); i++) {
                        File src = new File(arr.getString(i));
                        if (!src.exists()) continue;
                        count += zipRecursive(src, src.getName(), zos, buf);
                    }
                }
                res.put("ok", true);
                res.put("count", count);
                res.put("path", destZipPath);
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage());
                } catch (Exception ignored) {}
            }
            return res.toString();
        }

        private int zipRecursive(File file, String entryName, ZipOutputStream zos, byte[] buf) throws Exception {
            if (file.isDirectory()) {
                File[] children = file.listFiles();
                int c = 0;
                if (children == null || children.length == 0) {
                    zos.putNextEntry(new ZipEntry(entryName + "/"));
                    zos.closeEntry();
                    return 0;
                }
                for (File child : children) {
                    c += zipRecursive(child, entryName + "/" + child.getName(), zos, buf);
                }
                return c;
            }
            zos.putNextEntry(new ZipEntry(entryName));
            try (FileInputStream fis = new FileInputStream(file)) {
                int r;
                while ((r = fis.read(buf)) != -1) {
                    zos.write(buf, 0, r);
                }
            }
            zos.closeEntry();
            return 1;
        }

        @JavascriptInterface
        public boolean copyPath(String srcPath, String destPath) {
            try {
                File src = new File(srcPath);
                File dst = new File(destPath);
                if (!src.exists()) return false;
                return copyRecursive(src, dst);
            } catch (Exception e) {
                return false;
            }
        }

        private boolean copyRecursive(File src, File dst) throws Exception {
            if (src.isDirectory()) {
                if (!dst.exists()) dst.mkdirs();
                File[] children = src.listFiles();
                if (children != null) {
                    for (File c : children) {
                        copyRecursive(c, new File(dst, c.getName()));
                    }
                }
                return true;
            }
            File parent = dst.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            try (FileInputStream fis = new FileInputStream(src);
                 FileOutputStream fos = new FileOutputStream(dst)) {
                byte[] buf = new byte[16384];
                int r;
                while ((r = fis.read(buf)) != -1) {
                    fos.write(buf, 0, r);
                }
            }
            return true;
        }

        @JavascriptInterface
        public boolean movePath(String srcPath, String destPath) {
            try {
                File src = new File(srcPath);
                File dst = new File(destPath);
                if (!src.exists()) return false;
                if (src.renameTo(dst)) return true;
                if (copyRecursive(src, dst)) {
                    return deleteRecursive(src);
                }
                return false;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String getInfo(String path) {
            JSONObject res = new JSONObject();
            try {
                File f = new File(path);
                if (!f.exists()) {
                    res.put("ok", false);
                    return res.toString();
                }
                res.put("ok", true);
                res.put("name", f.getName());
                res.put("path", f.getAbsolutePath());
                res.put("isDir", f.isDirectory());
                res.put("size", f.isDirectory() ? dirSize(f, 0) : f.length());
                res.put("mtime", f.lastModified());
                res.put("canRead", f.canRead());
                res.put("canWrite", f.canWrite());
            } catch (Exception e) {
                try { res.put("ok", false); } catch (Exception ignored) {}
            }
            return res.toString();
        }

        private long dirSize(File f, int depth) {
            if (depth > 8) return 0;
            long sum = 0;
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) {
                    sum += c.isDirectory() ? dirSize(c, depth + 1) : c.length();
                }
            }
            return sum;
        }

        @JavascriptInterface
        public boolean writeText(String path, String content) {
            try {
                File f = new File(path);
                File parent = f.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                try (FileOutputStream fos = new FileOutputStream(f)) {
                    fos.write(content.getBytes(StandardCharsets.UTF_8));
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean mkdir(String path) {
            try {
                return new File(path).mkdirs();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean rename(String oldPath, String newPath) {
            try {
                return new File(oldPath).renameTo(new File(newPath));
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean deletePath(String path) {
            return deleteRecursive(new File(path));
        }


        @JavascriptInterface
        public String findHexOffsetInFile(String filePath, String patternHex, int limit) {
            JSONObject res = new JSONObject();
            try {
                String[] rawTokens = patternHex.trim().split("[\\s,]+");
                if (rawTokens.length == 0 || (rawTokens.length == 1 && rawTokens[0].isEmpty())) {
                    res.put("ok", false);
                    res.put("error", "Pattern rỗng");
                    return res.toString();
                }
                int[] pat = new int[rawTokens.length];
                for (int i = 0; i < rawTokens.length; i++) {
                    String t = rawTokens[i].replaceFirst("^0[xX]", "");
                    if (t.equals("?") || t.equals("??") || t.equals("*")) pat[i] = -1;
                    else pat[i] = Integer.parseInt(t, 16) & 0xFF;
                }
                int maxHits = Math.max(1, Math.min(limit <= 0 ? 100 : limit, 500));
                File f = new File(filePath);
                long maxRead = Math.min(f.length(), 32L * 1024L * 1024L);
                byte[] data = new byte[(int) maxRead];
                try (FileInputStream fis = new FileInputStream(f)) {
                    int off = 0, r;
                    while (off < data.length && (r = fis.read(data, off, data.length - off)) > 0) off += r;
                }
                JSONArray matches = new JSONArray();
                for (int i = 0; i <= data.length - pat.length && matches.length() < maxHits; i++) {
                    boolean ok = true;
                    for (int j = 0; j < pat.length; j++) {
                        if (pat[j] != -1 && (data[i + j] & 0xFF) != pat[j]) { ok = false; break; }
                    }
                    if (ok) {
                        JSONObject m = new JSONObject();
                        m.put("offset", i);
                        m.put("hex", String.format("0x%08X", i));
                        matches.put(m);
                    }
                }
                res.put("ok", true);
                res.put("file_size", f.length());
                res.put("scanned_bytes", data.length);
                res.put("match_count", matches.length());
                res.put("matches", matches);
            } catch (Exception e) {
                try { res.put("ok", false); res.put("error", e.getMessage()); } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String inspectFileHeader(String filePath) {
            JSONObject res = new JSONObject();
            try {
                File f = new File(filePath);
                byte[] h = new byte[Math.min(128, (int) Math.max(0, f.length()))];
                try (FileInputStream fis = new FileInputStream(f)) {
                    int off = 0, r;
                    while (off < h.length && (r = fis.read(h, off, h.length - off)) > 0) off += r;
                }
                String fmt = "unknown";
                if (h.length >= 4 && h[0] == 0x7F && h[1] == 0x45 && h[2] == 0x4C && h[3] == 0x46) {
                    fmt = "ELF";
                    res.put("elf_class", h.length > 4 && h[4] == 2 ? "ELF64" : "ELF32");
                    res.put("endianness", h.length > 5 && h[5] == 1 ? "little-endian" : "big-endian");
                    if (h.length >= 20) {
                        boolean le = h[5] == 1;
                        int mach = le ? ((h[18] & 0xFF) | ((h[19] & 0xFF) << 8)) : (((h[18] & 0xFF) << 8) | (h[19] & 0xFF));
                        String arch = mach == 183 ? "ARM64/AArch64" : mach == 40 ? "ARM" : mach == 62 ? "x86_64" : mach == 3 ? "x86" : ("0x" + Integer.toHexString(mach));
                        res.put("machine", arch);
                    }
                } else if (h.length >= 4 && h[0] == 0x64 && h[1] == 0x65 && h[2] == 0x78 && h[3] == 0x0A) {
                    fmt = "DEX";
                } else if (h.length >= 4 && h[0] == 0x50 && h[1] == 0x4B && h[2] == 0x03 && h[3] == 0x04) {
                    fmt = "ZIP/APK/JAR";
                } else if (h.length >= 4 && h[0] == 0x03 && h[1] == 0x00 && h[2] == 0x08 && h[3] == 0x00) {
                    fmt = "Android Binary XML (AXML)";
                } else if (h.length >= 4 && h[0] == 0x02 && h[1] == 0x00 && h[2] == 0x0C && h[3] == 0x00) {
                    fmt = "Android Resource Table (ARSC)";
                }
                res.put("ok", true);
                res.put("format", fmt);
                res.put("size_bytes", f.length());
            } catch (Exception e) {
                try { res.put("ok", false); res.put("error", e.getMessage()); } catch (Exception ignored) {}
            }
            return res.toString();
        }

        @JavascriptInterface
        public String listNativeLibs(String zipPath) {
            JSONObject res = new JSONObject();
            try (ZipFile zf = new ZipFile(zipPath)) {
                JSONObject byAbi = new JSONObject();
                int total = 0;
                Enumeration<? extends ZipEntry> entries = zf.entries();
                while (entries.hasMoreElements()) {
                    ZipEntry e = entries.nextElement();
                    if (e.isDirectory()) continue;
                    String name = e.getName();
                    if (name.startsWith("lib/") && name.endsWith(".so")) {
                        String[] parts = name.split("/");
                        if (parts.length == 3) {
                            String abi = parts[1];
                            JSONArray arr = byAbi.has(abi) ? byAbi.getJSONArray(abi) : new JSONArray();
                            arr.put(parts[2]);
                            byAbi.put(abi, arr);
                            total++;
                        }
                    }
                }
                res.put("ok", true);
                res.put("total_so", total);
                res.put("by_abi", byAbi);
            } catch (Exception e) {
                try { res.put("ok", false); res.put("error", e.getMessage()); } catch (Exception ignored) {}
            }
            return res.toString();
        }

        private boolean deleteRecursive(File f) {
            if (f == null || !f.exists()) return false;
            if (f.isDirectory()) {
                File[] children = f.listFiles();
                if (children != null) {
                    for (File c : children) deleteRecursive(c);
                }
            }
            return f.delete();
        }
    }
}
