package com.nexus.aistudio;

import android.content.Context;

import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

public class ApkValidatorAndSigner {
    private static final String DEBUG_ASSET_NAME = "nexus-debug.p12";
    private static final String DEBUG_PASS = "android";
    private static final String DEBUG_ALIAS = "androiddebugkey";

    public static JSONObject signApkWithDebugKey(Context context, File inputApk, File outputApk) {
        JSONObject res = new JSONObject();
        try {
            KeyStore ks = KeyStore.getInstance("PKCS12");
            try (InputStream is = context.getAssets().open(DEBUG_ASSET_NAME)) {
                ks.load(is, DEBUG_PASS.toCharArray());
            }
            PrivateKey privateKey = (PrivateKey) ks.getKey(DEBUG_ALIAS, DEBUG_PASS.toCharArray());
            if (privateKey == null) {
                Enumeration<String> aliases = ks.aliases();
                if (aliases.hasMoreElements()) {
                    String fallbackAlias = aliases.nextElement();
                    privateKey = (PrivateKey) ks.getKey(fallbackAlias, DEBUG_PASS.toCharArray());
                    Certificate[] chain = ks.getCertificateChain(fallbackAlias);
                    return runApkSigner(inputApk, outputApk, privateKey, chain, fallbackAlias);
                }
                res.put("ok", false);
                res.put("error", "Không tìm thấy private key trong keystore nội bộ");
                return res;
            }
            Certificate[] chain = ks.getCertificateChain(DEBUG_ALIAS);
            return runApkSigner(inputApk, outputApk, privateKey, chain, DEBUG_ALIAS);
        } catch (Exception e) {
            try {
                res.put("ok", false);
                res.put("error", e.getMessage() != null ? e.getMessage() : "Lỗi ký APK");
            } catch (Exception ignored) {}
            return res;
        }
    }

    private static JSONObject runApkSigner(File inputApk, File outputApk, PrivateKey privateKey, Certificate[] chain, String alias) throws Exception {
        JSONObject res = new JSONObject();
        List<X509Certificate> certs = new ArrayList<>();
        if (chain != null) {
            for (Certificate c : chain) {
                if (c instanceof X509Certificate) {
                    certs.add((X509Certificate) c);
                }
            }
        }
        if (privateKey == null || certs.isEmpty()) {
            res.put("ok", false);
            res.put("error", "Thiếu certificate chain hoặc private key để ký APK");
            return res;
        }
        if (outputApk.exists()) {
            outputApk.delete();
        }
        ApkSigner.SignerConfig signerConfig = new ApkSigner.SignerConfig.Builder(
                alias != null ? alias.toUpperCase() : "NEXUSDEBUG",
                privateKey,
                certs
        ).build();

        ApkSigner signer = new ApkSigner.Builder(Collections.singletonList(signerConfig))
                .setInputApk(inputApk)
                .setOutputApk(outputApk)
                .setV1SigningEnabled(true)
                .setV2SigningEnabled(true)
                .setV3SigningEnabled(true)
                .build();
        signer.sign();

        res.put("ok", true);
        res.put("output", outputApk.getAbsolutePath());
        res.put("size", outputApk.length());
        res.put("schemes", "v1+v2+v3");
        return res;
    }

    public static JSONObject verifyApk(File apkFile) {
        JSONObject report = new JSONObject();
        JSONArray errors = new JSONArray();
        JSONArray warnings = new JSONArray();
        boolean zipOk = false;
        boolean hasManifest = false;
        boolean manifestBinaryAxml = false;
        boolean hasDex = false;
        boolean resourcesArscPresent = false;
        boolean resourcesArscStored = true;
        boolean isSplitApk = false;
        boolean sigVerified = false;
        boolean v1Ok = false;
        boolean v2Ok = false;
        boolean v3Ok = false;
        int entryCount = 0;

        try {
            if (apkFile == null || !apkFile.exists() || apkFile.length() == 0) {
                errors.put("File APK không tồn tại hoặc rỗng.");
                report.put("ok", false);
                report.put("errors", errors);
                report.put("warnings", warnings);
                return report;
            }

            try (ZipFile zf = new ZipFile(apkFile)) {
                zipOk = true;
                entryCount = zf.size();
                if (entryCount == 0) {
                    errors.put("APK không có tệp nào bên trong.");
                }

                Enumeration<? extends ZipEntry> entries = zf.entries();
                byte[] buf = new byte[8192];
                while (entries.hasMoreElements()) {
                    ZipEntry e = entries.nextElement();
                    String name = e.getName();
                    if ("AndroidManifest.xml".equals(name)) {
                        hasManifest = true;
                        byte[] manifestBytes = readUpTo(zf, e, 256 * 1024, buf);
                        manifestBinaryAxml = manifestBytes.length >= 4
                                && manifestBytes[0] == 0x03
                                && manifestBytes[1] == 0x00
                                && manifestBytes[2] == 0x08
                                && manifestBytes[3] == 0x00;
                        if (!manifestBinaryAxml) {
                            errors.put("AndroidManifest.xml không phải định dạng nhị phân AXML hợp lệ.");
                        }
                        String asciiView = new String(manifestBytes, StandardCharsets.ISO_8859_1);
                        if (asciiView.contains("com.android.vending.splits.required")
                                || asciiView.contains("requiredSplitTypes")) {
                            isSplitApk = true;
                            warnings.put("APK này thuộc bộ Split APK (requiredSplitTypes). Cài riêng một file base.apk có thể thiếu split đi kèm.");
                        }
                    } else if (name.endsWith(".dex") && !name.contains("/")) {
                        hasDex = true;
                    } else if ("resources.arsc".equals(name)) {
                        resourcesArscPresent = true;
                        if (e.getMethod() != ZipEntry.STORED) {
                            resourcesArscStored = false;
                            errors.put("resources.arsc đang bị nén (DEFLATED) thay vì STORED — sẽ gây lỗi cài đặt trên Android 11+.");
                        }
                    } else if (name.startsWith("lib/") && name.endsWith(".so")) {
                        if (e.getMethod() != ZipEntry.STORED) {
                            warnings.put("Thư viện native đang nén (DEFLATED): " + name);
                        }
                    }
                }
            }

            if (!hasManifest) {
                errors.put("Thiếu AndroidManifest.xml.");
            }
            if (!hasDex) {
                errors.put("Thiếu file classes.dex.");
            }

            try {
                ApkVerifier verifier = new ApkVerifier.Builder(apkFile).build();
                ApkVerifier.Result vRes = verifier.verify();
                sigVerified = vRes.isVerified();
                v1Ok = vRes.isVerifiedUsingV1Scheme();
                v2Ok = vRes.isVerifiedUsingV2Scheme();
                v3Ok = vRes.isVerifiedUsingV3Scheme();
                if (!sigVerified) {
                    for (ApkVerifier.IssueWithParams issue : vRes.getErrors()) {
                        errors.put("Chữ ký APK: " + issue.toString());
                    }
                    if (vRes.getErrors().isEmpty()) {
                        errors.put("Chữ ký APK chưa hợp lệ.");
                    }
                }
                for (ApkVerifier.IssueWithParams w : vRes.getWarnings()) {
                    warnings.put("Cảnh báo chữ ký: " + w.toString());
                }
            } catch (Exception ve) {
                errors.put("Không kiểm tra được chữ ký: " + (ve.getMessage() != null ? ve.getMessage() : "unknown"));
            }

            boolean allOk = zipOk && hasManifest && manifestBinaryAxml && hasDex
                    && (!resourcesArscPresent || resourcesArscStored)
                    && sigVerified && errors.length() == 0;

            report.put("ok", allOk);
            report.put("file", apkFile.getAbsolutePath());
            report.put("size", apkFile.length());
            report.put("entry_count", entryCount);
            report.put("zip_ok", zipOk);
            report.put("has_manifest", hasManifest);
            report.put("manifest_binary_axml", manifestBinaryAxml);
            report.put("has_dex", hasDex);
            report.put("resources_arsc_ok", !resourcesArscPresent || resourcesArscStored);
            report.put("is_split_apk", isSplitApk);
            report.put("signature_verified", sigVerified);
            report.put("v1_verified", v1Ok);
            report.put("v2_verified", v2Ok);
            report.put("v3_verified", v3Ok);
            report.put("errors", errors);
            report.put("warnings", warnings);
        } catch (Exception e) {
            try {
                errors.put(e.getMessage() != null ? e.getMessage() : "Lỗi kiểm tra APK");
                report.put("ok", false);
                report.put("errors", errors);
                report.put("warnings", warnings);
            } catch (Exception ignored) {}
        }
        return report;
    }

    private static byte[] readUpTo(ZipFile zf, ZipEntry e, int maxBytes, byte[] buf) throws Exception {
        try (InputStream is = zf.getInputStream(e);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            int r;
            int total = 0;
            while ((r = is.read(buf)) != -1 && total < maxBytes) {
                int toWrite = Math.min(r, maxBytes - total);
                bos.write(buf, 0, toWrite);
                total += toWrite;
            }
            return bos.toByteArray();
        }
    }
}
