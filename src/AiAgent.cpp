#include "AiAgent.hpp"
#include "ClientModules.hpp"
#include "GameAPI.hpp"
#include "LuaEngine.hpp"
#include "MemoryScanner.hpp"
#include "Menu.hpp"
#include "xdl.h"
#include "imgui.h"
#include "imgui_internal.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <jni.h>
#include <sstream>

namespace {
const char* kGeminiModels[] = {
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
    "gemini-1.5-pro",
    "gemini-1.5-flash",
    "gemini-1.5-flash-8b",
    "Custom..."
};

void EnsureDefaultModels(std::vector<std::string>& models) {
    if (!models.empty()) return;
    for (int i = 0; i < IM_ARRAYSIZE(kGeminiModels); ++i) {
        models.emplace_back(kGeminiModels[i]);
    }
}

std::string JsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8]{};
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
                break;
        }
    }
    return out;
}

std::string JsonUnescape(const std::string& raw) {
    std::string out;
    out.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); ++i) {
        if (raw[i] == '\\' && i + 1 < raw.size()) {
            char nxt = raw[i + 1];
            if (nxt == 'n') { out += '\n'; i++; continue; }
            if (nxt == 'r') { i++; continue; }
            if (nxt == 't') { out += '\t'; i++; continue; }
            if (nxt == '"') { out += '"'; i++; continue; }
            if (nxt == '\\') { out += '\\'; i++; continue; }
            if (nxt == '/') { out += '/'; i++; continue; }
            if (nxt == 'u' && i + 5 < raw.size()) {
                unsigned int cp = 0;
                if (std::sscanf(raw.substr(i + 2, 4).c_str(), "%x", &cp) == 1) {
                    if (cp < 0x80) out += static_cast<char>(cp);
                    else if (cp < 0x800) {
                        out += static_cast<char>(0xC0 | (cp >> 6));
                        out += static_cast<char>(0x80 | (cp & 0x3F));
                    } else {
                        out += static_cast<char>(0xE0 | (cp >> 12));
                        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
                        out += static_cast<char>(0x80 | (cp & 0x3F));
                    }
                    i += 5;
                    continue;
                }
            }
        }
        out += raw[i];
    }
    return out;
}

std::string ExtractJsonStringField(const std::string& json, const std::string& key, size_t startPos = 0) {
    std::string pat = "\"" + key + "\"";
    size_t pos = json.find(pat, startPos);
    if (pos == std::string::npos) return "";
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return "";
    pos = json.find('"', pos + 1);
    if (pos == std::string::npos) return "";
    size_t i = pos + 1;
    std::string raw;
    while (i < json.size()) {
        if (json[i] == '\\' && i + 1 < json.size()) {
            raw += json[i];
            raw += json[i + 1];
            i += 2;
        } else if (json[i] == '"') {
            break;
        } else {
            raw += json[i++];
        }
    }
    return JsonUnescape(raw);
}

std::string ExtractGeminiReplyText(const std::string& json) {
    size_t candPos = json.find("\"candidates\"");
    size_t searchStart = (candPos == std::string::npos) ? 0 : candPos;
    std::string best;
    size_t pos = searchStart;
    while (true) {
        size_t tPos = json.find("\"text\"", pos);
        if (tPos == std::string::npos) break;
        // Kiem tra xem block part nay co "thought": true khong
        size_t objStart = json.rfind('{', tPos);
        size_t objEnd = json.find('}', tPos);
        bool isThought = false;
        if (objStart != std::string::npos && objEnd != std::string::npos && objEnd > objStart) {
            std::string chunk = json.substr(objStart, std::min<size_t>(256, tPos - objStart));
            if (chunk.find("\"thought\"") != std::string::npos && chunk.find("true") != std::string::npos) {
                isThought = true;
            }
        }
        std::string txt = ExtractJsonStringField(json, "text", tPos);
        pos = tPos + 6;
        if (!txt.empty() && !isThought) {
            best = txt;
        }
    }
    if (best.empty()) best = ExtractJsonStringField(json, "text", searchStart);
    return best;
}

bool ExtractJsonBoolField(const std::string& json, const std::string& key, bool defVal = false) {
    std::string pat = "\"" + key + "\"";
    size_t pos = json.find(pat);
    if (pos == std::string::npos) return defVal;
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return defVal;
    size_t tPos = json.find("true", pos);
    size_t fPos = json.find("false", pos);
    if (tPos != std::string::npos && (fPos == std::string::npos || tPos < fPos) && tPos - pos < 12) return true;
    if (fPos != std::string::npos && fPos - pos < 12) return false;
    return defVal;
}

double ExtractJsonNumberField(const std::string& json, const std::string& key, double defVal = 0.0) {
    std::string pat = "\"" + key + "\"";
    size_t pos = json.find(pat);
    if (pos == std::string::npos) return defVal;
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return defVal;
    while (pos + 1 < json.size() && (json[pos + 1] == ' ' || json[pos + 1] == '\t')) pos++;
    char* endPtr = nullptr;
    double v = std::strtod(json.c_str() + pos + 1, &endPtr);
    if (endPtr == json.c_str() + pos + 1) return defVal;
    return v;
}

std::string ExtractToolBlock(const std::string& text) {
    size_t pos = text.find("{\"tool\"");
    if (pos == std::string::npos) pos = text.find("{ \"tool\"");
    if (pos == std::string::npos) return "";
    int depth = 0;
    bool inStr = false;
    for (size_t i = pos; i < text.size(); ++i) {
        char c = text[i];
        if (c == '\\' && inStr && i + 1 < text.size()) { i++; continue; }
        if (c == '"') inStr = !inStr;
        else if (!inStr) {
            if (c == '{') depth++;
            else if (c == '}') {
                depth--;
                if (depth == 0) return text.substr(pos, i - pos + 1);
            }
        }
    }
    return "";
}

JavaVM* GetArtJavaVM() {
    void* art = xdl_open("libart.so", XDL_DEFAULT);
    if (!art) return nullptr;
    using GetVMs_t = jint (*)(JavaVM**, jsize, jsize*);
    auto fn = reinterpret_cast<GetVMs_t>(xdl_sym(art, "JNI_GetCreatedJavaVMs", nullptr));
    xdl_close(art);
    if (!fn) return nullptr;
    JavaVM* vm = nullptr;
    jsize cnt = 0;
    if (fn(&vm, 1, &cnt) != JNI_OK || cnt <= 0) return nullptr;
    return vm;
}

void EnsureLooper(JNIEnv* env) {
    jclass looperCls = env->FindClass("android/os/Looper");
    if (!looperCls) { if (env->ExceptionCheck()) env->ExceptionClear(); return; }
    jmethodID myLooper = env->GetStaticMethodID(looperCls, "myLooper", "()Landroid/os/Looper;");
    jmethodID prepare = env->GetStaticMethodID(looperCls, "prepare", "()V");
    if (myLooper && prepare) {
        jobject cur = env->CallStaticObjectMethod(looperCls, myLooper);
        if (env->ExceptionCheck()) env->ExceptionClear();
        if (!cur) {
            env->CallStaticVoidMethod(looperCls, prepare);
            if (env->ExceptionCheck()) env->ExceptionClear();
        } else {
            env->DeleteLocalRef(cur);
        }
    }
    env->DeleteLocalRef(looperCls);
}

std::string ConsumeJniException(JNIEnv* env) {
    if (!env->ExceptionCheck()) return "";
    jthrowable ex = env->ExceptionOccurred();
    env->ExceptionClear();
    if (!ex) return "Java Exception";
    jclass thrCls = env->FindClass("java/lang/Throwable");
    std::string msg = "Java Exception";
    if (thrCls) {
        jmethodID toStr = env->GetMethodID(thrCls, "toString", "()Ljava/lang/String;");
        if (toStr) {
            jstring jmsg = static_cast<jstring>(env->CallObjectMethod(ex, toStr));
            if (env->ExceptionCheck()) { env->ExceptionClear(); jmsg = nullptr; }
            if (jmsg) {
                const char* utf = env->GetStringUTFChars(jmsg, nullptr);
                if (utf) {
                    msg = utf;
                    env->ReleaseStringUTFChars(jmsg, utf);
                }
                env->DeleteLocalRef(jmsg);
            }
        }
        env->DeleteLocalRef(thrCls);
    }
    env->DeleteLocalRef(ex);
    return msg;
}

ScanType ParseScanType(const std::string& s) {
    if (s == "Byte" || s == "BYTE") return ScanType::Byte;
    if (s == "Word" || s == "WORD") return ScanType::Word;
    if (s == "Dword" || s == "DWORD" || s == "Int") return ScanType::Dword;
    if (s == "Qword" || s == "QWORD") return ScanType::Qword;
    if (s == "Double" || s == "DOUBLE") return ScanType::Double;
    return ScanType::Float;
}

ScanCondition ParseScanCond(const std::string& s) {
    if (s == "NotEqual") return ScanCondition::NotEqual;
    if (s == "Greater") return ScanCondition::Greater;
    if (s == "Less") return ScanCondition::Less;
    if (s == "Range") return ScanCondition::Range;
    if (s == "Changed") return ScanCondition::Changed;
    if (s == "Unchanged") return ScanCondition::Unchanged;
    if (s == "Increased") return ScanCondition::Increased;
    if (s == "Decreased") return ScanCondition::Decreased;
    return ScanCondition::Exact;
}
} // namespace

AiAgent::~AiAgent() {
    Stop();
}

void AiAgent::SetApiKey(const std::string& key) {
    std::snprintf(m_apiKeyBuf, sizeof(m_apiKeyBuf), "%s", key.c_str());
}

std::string AiAgent::GetApiKey() const {
    return std::string(m_apiKeyBuf);
}

void AiAgent::SetModel(const std::string& model) {
    if (model.empty()) return;
    std::lock_guard<std::mutex> lock(m_modelsMutex);
    EnsureDefaultModels(m_models);
    int customIdx = static_cast<int>(m_models.size()) - 1;
    for (int i = 0; i < customIdx; ++i) {
        if (model == m_models[i]) {
            m_modelIdx = i;
            std::snprintf(m_customModelBuf, sizeof(m_customModelBuf), "%s", model.c_str());
            return;
        }
    }
    m_modelIdx = customIdx;
    std::snprintf(m_customModelBuf, sizeof(m_customModelBuf), "%s", model.c_str());
}

std::string AiAgent::GetModel() const {
    std::lock_guard<std::mutex> lock(m_modelsMutex);
    if (m_models.empty()) {
        int count = IM_ARRAYSIZE(kGeminiModels) - 1;
        if (m_modelIdx >= 0 && m_modelIdx < count) return std::string(kGeminiModels[m_modelIdx]);
        return std::string(m_customModelBuf);
    }
    int customIdx = static_cast<int>(m_models.size()) - 1;
    if (m_modelIdx >= 0 && m_modelIdx < customIdx) {
        return m_models[m_modelIdx];
    }
    return std::string(m_customModelBuf);
}

void AiAgent::PushChat(const std::string& role, const std::string& text) {
    std::lock_guard<std::mutex> lock(m_chatMutex);
    m_chat.push_back({role, text});
    if (m_chat.size() > 80) m_chat.erase(m_chat.begin());
}

void AiAgent::Stop() {
    // Khong bao gio goi thread::join() tren UI/Render thread vi se lam game tut 0 FPS/TPS!
    m_reqSeq.fetch_add(1);
    m_stopRequested.store(true);
    m_busy.store(false);
    std::lock_guard<std::mutex> lock(m_chatMutex);
    m_statusText = "Đã dừng tác vụ AI";
}

std::string AiAgent::CallGeminiHttp(const std::string& urlStr, const std::string& method, const std::string& jsonBody, int& outHttpCode) {
    outHttpCode = 0;
    JavaVM* vm = GetArtJavaVM();
    if (!vm) return "{\"error\":{\"message\":\"Khong tim thay JavaVM\"}}";

    JNIEnv* env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) {
            return "{\"error\":{\"message\":\"AttachCurrentThread that bai\"}}";
        }
        attached = true;
    }
    EnsureLooper(env);

    std::string resultStr;
    std::string javaErr;
    jclass urlCls = env->FindClass("java/net/URL");
    jclass connCls = env->FindClass("java/net/HttpURLConnection");
    jclass osCls = env->FindClass("java/io/OutputStream");
    jclass isCls = env->FindClass("java/io/InputStream");
    jclass baosCls = env->FindClass("java/io/ByteArrayOutputStream");

    if (urlCls && connCls && osCls && isCls && baosCls) {
        jmethodID urlCtor = env->GetMethodID(urlCls, "<init>", "(Ljava/lang/String;)V");
        jmethodID openConn = env->GetMethodID(urlCls, "openConnection", "()Ljava/net/URLConnection;");
        jstring jUrl = env->NewStringUTF(urlStr.c_str());
        jobject urlObj = env->NewObject(urlCls, urlCtor, jUrl);
        if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); urlObj = nullptr; }
        jobject conn = urlObj ? env->CallObjectMethod(urlObj, openConn) : nullptr;
        if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); conn = nullptr; }

        if (conn) {
            jmethodID setMethod = env->GetMethodID(connCls, "setRequestMethod", "(Ljava/lang/String;)V");
            jmethodID setDoOut = env->GetMethodID(connCls, "setDoOutput", "(Z)V");
            jmethodID setConnTo = env->GetMethodID(connCls, "setConnectTimeout", "(I)V");
            jmethodID setReadTo = env->GetMethodID(connCls, "setReadTimeout", "(I)V");
            jmethodID setProp = env->GetMethodID(connCls, "setRequestProperty", "(Ljava/lang/String;Ljava/lang/String;)V");
            jmethodID getOut = env->GetMethodID(connCls, "getOutputStream", "()Ljava/io/OutputStream;");
            jmethodID getCode = env->GetMethodID(connCls, "getResponseCode", "()I");
            jmethodID getIn = env->GetMethodID(connCls, "getInputStream", "()Ljava/io/InputStream;");
            jmethodID getErr = env->GetMethodID(connCls, "getErrorStream", "()Ljava/io/InputStream;");
            jmethodID disconn = env->GetMethodID(connCls, "disconnect", "()V");

            jstring jMethod = env->NewStringUTF(method.c_str());
            jstring jCtKey = env->NewStringUTF("Content-Type");
            jstring jCtVal = env->NewStringUTF("application/json; charset=UTF-8");
            jstring jConnKey = env->NewStringUTF("Connection");
            jstring jConnVal = env->NewStringUTF("close");

            env->CallVoidMethod(conn, setMethod, jMethod);
            env->CallVoidMethod(conn, setProp, jConnKey, jConnVal);
            env->CallVoidMethod(conn, setConnTo, 12000);
            env->CallVoidMethod(conn, setReadTo, 45000);
            if (env->ExceptionCheck()) javaErr = ConsumeJniException(env);

            if (method == "POST" && javaErr.empty()) {
                env->CallVoidMethod(conn, setDoOut, JNI_TRUE);
                env->CallVoidMethod(conn, setProp, jCtKey, jCtVal);
                jobject os = env->CallObjectMethod(conn, getOut);
                if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); os = nullptr; }
                if (os) {
                    jsize bodyLen = static_cast<jsize>(jsonBody.size());
                    jbyteArray jBytes = env->NewByteArray(bodyLen);
                    env->SetByteArrayRegion(jBytes, 0, bodyLen, reinterpret_cast<const jbyte*>(jsonBody.data()));
                    jmethodID osWrite = env->GetMethodID(osCls, "write", "([B)V");
                    jmethodID osClose = env->GetMethodID(osCls, "close", "()V");
                    env->CallVoidMethod(os, osWrite, jBytes);
                    env->CallVoidMethod(os, osClose);
                    if (env->ExceptionCheck()) javaErr = ConsumeJniException(env);
                    env->DeleteLocalRef(jBytes);
                    env->DeleteLocalRef(os);
                }
            }

            if (javaErr.empty()) {
                outHttpCode = env->CallIntMethod(conn, getCode);
                if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); outHttpCode = 0; }
            }

            if (outHttpCode > 0) {
                jobject stream = (outHttpCode >= 200 && outHttpCode < 400)
                                 ? env->CallObjectMethod(conn, getIn)
                                 : env->CallObjectMethod(conn, getErr);
                if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); stream = nullptr; }
                if (stream) {
                    jmethodID baosCtor = env->GetMethodID(baosCls, "<init>", "()V");
                    jmethodID baosWrite = env->GetMethodID(baosCls, "write", "([BII)V");
                    jmethodID baosToBytes = env->GetMethodID(baosCls, "toByteArray", "()[B");
                    jmethodID isRead = env->GetMethodID(isCls, "read", "([B)I");
                    jmethodID isClose = env->GetMethodID(isCls, "close", "()V");

                    jobject baos = env->NewObject(baosCls, baosCtor);
                    jbyteArray buf = env->NewByteArray(4096);
                    while (true) {
                        jint n = env->CallIntMethod(stream, isRead, buf);
                        if (env->ExceptionCheck()) { javaErr = ConsumeJniException(env); break; }
                        if (n <= 0) break;
                        env->CallVoidMethod(baos, baosWrite, buf, 0, n);
                    }
                    env->CallVoidMethod(stream, isClose);
                    if (env->ExceptionCheck()) env->ExceptionClear();

                    jbyteArray outArr = static_cast<jbyteArray>(env->CallObjectMethod(baos, baosToBytes));
                    if (outArr) {
                        jsize len = env->GetArrayLength(outArr);
                        jbyte* ptr = env->GetByteArrayElements(outArr, nullptr);
                        if (ptr && len > 0) {
                            resultStr.assign(reinterpret_cast<const char*>(ptr), static_cast<size_t>(len));
                        }
                        if (ptr) env->ReleaseByteArrayElements(outArr, ptr, JNI_ABORT);
                        env->DeleteLocalRef(outArr);
                    }
                    env->DeleteLocalRef(buf);
                    env->DeleteLocalRef(baos);
                    env->DeleteLocalRef(stream);
                }
            }

            env->CallVoidMethod(conn, disconn);
            if (env->ExceptionCheck()) env->ExceptionClear();
            env->DeleteLocalRef(jMethod);
            env->DeleteLocalRef(jCtKey);
            env->DeleteLocalRef(jCtVal);
            env->DeleteLocalRef(jConnKey);
            env->DeleteLocalRef(jConnVal);
            env->DeleteLocalRef(conn);
        }
        if (urlObj) env->DeleteLocalRef(urlObj);
        if (jUrl) env->DeleteLocalRef(jUrl);
    } else {
        if (env->ExceptionCheck()) javaErr = ConsumeJniException(env);
    }

    if (urlCls) env->DeleteLocalRef(urlCls);
    if (connCls) env->DeleteLocalRef(connCls);
    if (osCls) env->DeleteLocalRef(osCls);
    if (isCls) env->DeleteLocalRef(isCls);
    if (baosCls) env->DeleteLocalRef(baosCls);
    if (attached) vm->DetachCurrentThread();

    if (resultStr.empty()) {
        std::string msg = javaErr.empty() ? "Loi ket noi mang hoac timeout (kiem tra WiFi/VPN/API Key)" : javaErr;
        return "{\"error\":{\"message\":\"" + JsonEscape(msg) + "\"}}";
    }
    return resultStr;
}

std::string AiAgent::ExecuteToolJson(const std::string& jsonStr, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules) {
    std::string tool = ExtractJsonStringField(jsonStr, "tool");
    if (tool == "get_state") {
        std::ostringstream oss;
        uintptr_t base = scanner ? scanner->GetMcpeBaseAddress() : g_GameState.mcpeBase.load();
        oss << "mcpeBase=0x" << std::hex << base << std::dec
            << ", localPlayer=0x" << std::hex << g_GameState.localPlayer.load() << std::dec
            << ", firstSaved=0x" << std::hex << (scanner ? scanner->GetFirstSavedAddress() : 0) << std::dec;
        if (modules) oss << ", modules=[" << modules->GetStateSummary() << "]";
        return oss.str();
    }
    if (tool == "scan_first" && scanner) {
        std::string val = ExtractJsonStringField(jsonStr, "value");
        std::string typeS = ExtractJsonStringField(jsonStr, "type");
        std::string condS = ExtractJsonStringField(jsonStr, "cond");
        scanner->FirstScan(val.empty() ? "0" : val, "0", ParseScanType(typeS), ParseScanCond(condS));
        int wait = 0;
        while (scanner->IsScanning() && wait++ < 200) {
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        return "FirstScan xong: " + scanner->GetScanSummaryForAI(10);
    }
    if (tool == "scan_next" && scanner) {
        std::string val = ExtractJsonStringField(jsonStr, "value");
        std::string typeS = ExtractJsonStringField(jsonStr, "type");
        std::string condS = ExtractJsonStringField(jsonStr, "cond");
        scanner->NextScan(val.empty() ? "0" : val, "0", ParseScanType(typeS), ParseScanCond(condS));
        int wait = 0;
        while (scanner->IsScanning() && wait++ < 200) {
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        return "NextScan xong: " + scanner->GetScanSummaryForAI(10);
    }
    if (tool == "find_xyz" && scanner) {
        float x = static_cast<float>(ExtractJsonNumberField(jsonStr, "x", 0.0));
        float y = static_cast<float>(ExtractJsonNumberField(jsonStr, "y", -60.0));
        float z = static_cast<float>(ExtractJsonNumberField(jsonStr, "z", 0.0));
        uintptr_t foundY = 0;
        scanner->AutoFindVec3Async(x, y, z, [&foundY](uintptr_t yA) { foundY = yA; });
        int wait = 0;
        while (scanner->IsScanning() && wait++ < 150) {
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        if (foundY != 0) {
            std::ostringstream oss;
            oss << "Tim thay toa do XYZ! Y=0x" << std::hex << foundY << std::dec << " (da luu vao Da Luu)";
            return oss.str();
        }
        return "Khong tim thay toa do XYZ nay trong RAM.";
    }
    if (tool == "get_results" && scanner) {
        return scanner->GetScanSummaryForAI(15);
    }
    if (tool == "save_addr" && scanner) {
        std::string addrS = ExtractJsonStringField(jsonStr, "addr");
        std::string typeS = ExtractJsonStringField(jsonStr, "type");
        std::string valS = ExtractJsonStringField(jsonStr, "value");
        std::string lbl = ExtractJsonStringField(jsonStr, "label");
        bool freeze = ExtractJsonBoolField(jsonStr, "freeze", true);
        uintptr_t addr = static_cast<uintptr_t>(std::strtoull(addrS.c_str(), nullptr, 16));
        if (addr > 0 && addr < 0x40000000ULL) addr += scanner->GetMcpeBaseAddress();
        bool ok = scanner->SaveOrFreezeAddressForAI(addr, ParseScanType(typeS), freeze, valS, lbl);
        return ok ? ("Da luu vao tab Da Luu: " + addrS) : ("Luu that bai: " + addrS);
    }
    if (tool == "read_mem" && scanner) {
        std::string addrS = ExtractJsonStringField(jsonStr, "addr");
        std::string typeS = ExtractJsonStringField(jsonStr, "type");
        uintptr_t addr = static_cast<uintptr_t>(std::strtoull(addrS.c_str(), nullptr, 16));
        if (addr > 0 && addr < 0x40000000ULL) addr += scanner->GetMcpeBaseAddress();
        if (typeS == "Dword") {
            int32_t v = 0;
            if (scanner->SafeRead(addr, &v, 4)) return "Dword=" + std::to_string(v);
        } else {
            float v = 0.0f;
            if (scanner->SafeRead(addr, &v, 4)) return "Float=" + std::to_string(v);
        }
        return "Khong doc duoc bo nho tai " + addrS;
    }
    if (tool == "write_mem" && scanner) {
        std::string addrS = ExtractJsonStringField(jsonStr, "addr");
        std::string typeS = ExtractJsonStringField(jsonStr, "type");
        std::string valS = ExtractJsonStringField(jsonStr, "value");
        uintptr_t addr = static_cast<uintptr_t>(std::strtoull(addrS.c_str(), nullptr, 16));
        if (addr > 0 && addr < 0x40000000ULL) addr += scanner->GetMcpeBaseAddress();
        bool ok = false;
        if (typeS == "Dword") {
            int32_t v = static_cast<int32_t>(std::strtol(valS.c_str(), nullptr, 10));
            ok = scanner->SafeWrite(addr, &v, 4);
        } else {
            float v = std::strtof(valS.c_str(), nullptr);
            ok = scanner->SafeWrite(addr, &v, 4);
        }
        return ok ? "Write OK" : "Write Failed";
    }
    if (tool == "set_module" && modules) {
        std::string mod = ExtractJsonStringField(jsonStr, "module");
        bool en = ExtractJsonBoolField(jsonStr, "enabled", true);
        float val = static_cast<float>(ExtractJsonNumberField(jsonStr, "value", 0.0));
        float x = static_cast<float>(ExtractJsonNumberField(jsonStr, "x", 0.0));
        float y = static_cast<float>(ExtractJsonNumberField(jsonStr, "y", 80.0));
        float z = static_cast<float>(ExtractJsonNumberField(jsonStr, "z", 0.0));
        bool ok = modules->SetModuleFromAI(mod, en, val, x, y, z, scanner);
        return ok ? ("Module " + mod + " updated!") : ("Unknown module: " + mod);
    }
    if (tool == "run_lua" && luaEngine) {
        std::string code = ExtractJsonStringField(jsonStr, "code");
        if (code.empty()) return "Lua code rong!";
        luaEngine->SetScriptText(code);
        luaEngine->RunScript(code, scanner);
        return "Da nap va chay script Lua thanh cong!";
    }
    return "Tool khong hop le: " + tool;
}

void AiAgent::WorkerLoop(uint64_t reqId, std::string userPrompt, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules) {
    const std::string sysPrompt =
        "Ban la AETHER AI - tro ly thong minh tich hop trong menu mod MCBE 1.26.52.\n"
        "Cong cu JSON (chi xuat 1 JSON block neu can goi tool):\n"
        "- {\"tool\":\"get_state\"}\n"
        "- {\"tool\":\"scan_first\",\"value\":\"20\",\"type\":\"Float\",\"cond\":\"Exact\"}\n"
        "- {\"tool\":\"scan_next\",\"value\":\"18\",\"type\":\"Float\",\"cond\":\"Exact\"}\n"
        "- {\"tool\":\"find_xyz\",\"x\":-33,\"y\":-60,\"z\":-7}\n"
        "- {\"tool\":\"get_results\"}\n"
        "- {\"tool\":\"save_addr\",\"addr\":\"0x...\",\"type\":\"Float\",\"freeze\":true,\"value\":\"20\",\"label\":\"HP\"}\n"
        "- {\"tool\":\"read_mem\",\"addr\":\"0x...\",\"type\":\"Float\"}\n"
        "- {\"tool\":\"write_mem\",\"addr\":\"0x...\",\"type\":\"Float\",\"value\":\"999\"}\n"
        "- {\"tool\":\"set_module\",\"module\":\"fly|speed|killaura|hitbox|reach|freecam|esp|xray|fullbright|offhand|nofall|scaffold|tp\",\"enabled\":true,\"value\":0.25,\"x\":0,\"y\":80,\"z\":0}\n"
        "- {\"tool\":\"run_lua\",\"code\":\"...\"}\n"
        "Quy tac Scan: Trong MCBE, mau toi da thuong la 20 (Float). Khong tu doan scan_next khi nguoi choi chua doi gia tri! "
        "Sau scan_first, neu count > 5 hay bao so luong va yeu cau nguoi choi thay doi gia tri roi nhan lai. Neu count tu 1..5, hay dung save_addr de luu/dong bang vao Da Luu.\n"
        "Luon tra loi bang Tieng Viet co dau ro rang, ngan gon. Neu nguoi choi hoi tim toa do, dung tool find_xyz.";

    std::string convContext = "Yeu cau: " + userPrompt;

    for (int step = 0; step < 5; ++step) {
        if (m_stopRequested.load() || m_reqSeq.load() != reqId) return;
        {
            std::lock_guard<std::mutex> lock(m_chatMutex);
            m_statusText = "AI đang suy nghĩ (Bước " + std::to_string(step + 1) + ")...";
        }

        std::string body = "{\"system_instruction\":{\"parts\":[{\"text\":\"" + JsonEscape(sysPrompt) + "\"}]},"
                           "\"contents\":[{\"role\":\"user\",\"parts\":[{\"text\":\"" + JsonEscape(convContext) + "\"}]}],"
                           "\"generationConfig\":{\"maxOutputTokens\":1024}}";

        int httpCode = 0;
        std::string apiKey = m_apiKeyBuf;
        std::string model = GetModel();
        std::string resp;
        if (apiKey.empty() || model.empty()) {
            resp = "{\"error\":{\"message\":\"Chua nhap API Key hoac Model!\"}}";
        } else {
            std::string urlStr = "https://generativelanguage.googleapis.com/v1beta/models/" +
                                 model + ":generateContent?key=" + apiKey;
            resp = CallGeminiHttp(urlStr, "POST", body, httpCode);
        }

        if (m_stopRequested.load() || m_reqSeq.load() != reqId) return;

        if (httpCode < 200 || httpCode >= 300) {
            std::string errMsg = ExtractJsonStringField(resp, "message");
            if (errMsg.empty()) errMsg = "HTTP " + std::to_string(httpCode);
            PushChat("Err", errMsg);
            std::lock_guard<std::mutex> lock(m_chatMutex);
            m_statusText = "Lỗi API: " + errMsg;
            break;
        }

        std::string replyText = ExtractGeminiReplyText(resp);
        if (replyText.empty()) {
            PushChat("Err", "Phản hồi rỗng từ Gemini (có thể bị lọc nội dung hoặc sai model).");
            std::lock_guard<std::mutex> lock(m_chatMutex);
            m_statusText = "Phản hồi rỗng";
            break;
        }

        std::string toolJson = ExtractToolBlock(replyText);
        if (!toolJson.empty()) {
            PushChat("Tool", toolJson);
            std::string toolOut = ExecuteToolJson(toolJson, scanner, luaEngine, modules);
            PushChat("Result", toolOut);
            convContext += "\n[Assistant Tool]: " + toolJson + "\n[Result]: " + toolOut + "\nKet luan hoac goi tiep:";
        } else {
            PushChat("AI", replyText);
            std::lock_guard<std::mutex> lock(m_chatMutex);
            m_statusText = "Hoàn tất!";
            break;
        }
    }

    if (m_reqSeq.load() == reqId) {
        m_busy.store(false);
    }
}

void AiAgent::FetchModelsAsync() {
    if (m_busy.load()) return;
    std::string apiKey = m_apiKeyBuf;
    if (apiKey.empty()) {
        std::lock_guard<std::mutex> lock(m_chatMutex);
        m_statusText = "Hãy nhập API Key trước khi tải danh sách Model!";
        return;
    }
    uint64_t reqId = m_reqSeq.fetch_add(1) + 1;
    m_stopRequested.store(false);
    m_busy.store(true);
    {
        std::lock_guard<std::mutex> lock(m_chatMutex);
        m_statusText = "Đang tải danh sách Model từ Google...";
    }
    std::thread([this, reqId, apiKey]() {
        int httpCode = 0;
        std::string url = "https://generativelanguage.googleapis.com/v1beta/models?key=" + apiKey;
        std::string resp = CallGeminiHttp(url, "GET", "", httpCode);
        if (m_reqSeq.load() != reqId) return;

        if (httpCode >= 200 && httpCode < 300) {
            std::vector<std::string> fetched;
            size_t pos = 0;
            while (true) {
                size_t namePos = resp.find("\"name\"", pos);
                if (namePos == std::string::npos) break;
                std::string fullName = ExtractJsonStringField(resp, "name", namePos);
                pos = namePos + 6;
                if (fullName.rfind("models/", 0) == 0) {
                    std::string id = fullName.substr(7);
                    if (id.find("gemini") != std::string::npos || id.find("gemma") != std::string::npos ||
                        id.find("learnlm") != std::string::npos) {
                        if (std::find(fetched.begin(), fetched.end(), id) == fetched.end()) {
                            fetched.push_back(id);
                        }
                    }
                }
            }
            if (!fetched.empty()) {
                std::reverse(fetched.begin(), fetched.end());
                fetched.emplace_back("Custom...");
                {
                    std::lock_guard<std::mutex> lock(m_modelsMutex);
                    m_models = std::move(fetched);
                    m_modelIdx = 0;
                }
                std::lock_guard<std::mutex> lock(m_chatMutex);
                m_statusText = "Da tai " + std::to_string(m_models.size() - 1) + " model tu Google API!";
            } else {
                std::lock_guard<std::mutex> lock(m_chatMutex);
                m_statusText = "Khong tim thay model nao.";
            }
        } else {
            std::string err = ExtractJsonStringField(resp, "message");
            if (err.empty()) err = "HTTP " + std::to_string(httpCode);
            std::lock_guard<std::mutex> lock(m_chatMutex);
            m_statusText = "Loi tai Model: " + err;
        }
        if (m_reqSeq.load() == reqId) m_busy.store(false);
    }).detach();
}

void AiAgent::SendPrompt(const std::string& prompt, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules) {
    if (m_busy.load() || prompt.empty()) return;
    uint64_t reqId = m_reqSeq.fetch_add(1) + 1;
    m_stopRequested.store(false);
    m_busy.store(true);
    PushChat("You", prompt);
    if (m_onSave) m_onSave();
    std::thread(&AiAgent::WorkerLoop, this, reqId, prompt, scanner, luaEngine, modules).detach();
}

void AiAgent::DrawAiKeyboard(float s) {
    if (m_kbTarget < 1 || m_kbTarget > 3) return;
    char* targetBuf = m_promptBuf;
    size_t targetCap = sizeof(m_promptBuf);
    const char* fieldName = "Prompt";
    if (m_kbTarget == 1) { targetBuf = m_apiKeyBuf; targetCap = sizeof(m_apiKeyBuf); fieldName = "API Key"; }
    else if (m_kbTarget == 2) { targetBuf = m_customModelBuf; targetCap = sizeof(m_customModelBuf); fieldName = "Custom Model"; }

    float keyH = 28.0f * s;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    ImGui::PushStyleColor(ImGuiCol_Border, accent);
    ImGui::BeginChild("##AiKeyboard", ImVec2(-1.0f, keyH * 5.0f + 86.0f * s), true);
    ImGui::TextColored(accent, "> %s: %s", fieldName, (m_kbTarget == 1 && !m_showKey) ? "********" : targetBuf);

    float avail = ImGui::GetContentRegionAvail().x;
    float sp = ImGui::GetStyle().ItemSpacing.x;
    float keyW = std::clamp((avail - sp * 9.0f) / 10.0f, 26.0f * s, 58.0f * s);
    const char* rows[4][10] = {
        { "1","2","3","4","5","6","7","8","9","0" },
        { "q","w","e","r","t","y","u","i","o","p" },
        { "a","s","d","f","g","h","j","k","l","-" },
        { "z","x","c","v","b","n","m",".","_","<" }
    };
    for (int r = 0; r < 4; ++r) {
        for (int c = 0; c < 10; ++c) {
            const char* k = rows[r][c];
            if (c > 0) ImGui::SameLine();
            ImGui::PushID(r * 20 + c);
            if (ImGui::Button(k, ImVec2(keyW, keyH))) {
                ImGui::ClearActiveID();
                size_t len = std::strlen(targetBuf);
                if (std::strcmp(k, "<") == 0) {
                    if (len > 0) targetBuf[len - 1] = '\0';
                } else if (len + 1 < targetCap) {
                    std::strcat(targetBuf, k);
                }
            }
            ImGui::PopID();
        }
    }
    const char* spKeys[] = { "Space", "Clr", "Paste", "OK" };
    float spW = std::clamp((avail - sp * 3.0f) / 4.0f, 52.0f * s, 140.0f * s);
    for (int i = 0; i < 4; ++i) {
        if (i > 0) ImGui::SameLine();
        const char* k = spKeys[i];
        ImGui::PushID(100 + i);
        if (ImGui::Button(k, ImVec2(spW, keyH))) {
            ImGui::ClearActiveID();
            size_t len = std::strlen(targetBuf);
            if (std::strcmp(k, "OK") == 0) m_kbTarget = 0;
            else if (std::strcmp(k, "Clr") == 0) targetBuf[0] = '\0';
            else if (std::strcmp(k, "Space") == 0) { if (len + 1 < targetCap) std::strcat(targetBuf, " "); }
            else if (std::strcmp(k, "Paste") == 0) {
                const char* clip = ImGui::GetClipboardText();
                if (clip) std::snprintf(targetBuf, targetCap, "%s", clip);
            }
        }
        ImGui::PopID();
    }
    ImGui::EndChild();
    ImGui::PopStyleColor();
}

void AiAgent::DrawAiTab(MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules) {
    float s = ImGui::GetFontSize() / 24.0f;
    float availW = ImGui::GetContentRegionAvail().x;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    bool busy = m_busy.load();

    ImGui::TextColored(accent, "> AETHER AI AGENT (Gemini Multi-Model)");

    ImGui::Text("API Key:"); ImGui::SameLine();
    ImGui::SetNextItemWidth(std::min(200.0f * s, availW * 0.36f));
    ImGuiInputTextFlags keyFlags = m_showKey ? ImGuiInputTextFlags_None : ImGuiInputTextFlags_Password;
    if (ImGui::InputText("##GeminiKey", m_apiKeyBuf, sizeof(m_apiKeyBuf), keyFlags)) {
        if (m_onSave) m_onSave();
    }
    ImGui::SameLine();
    if (ImGui::Button("Paste##Key")) {
        const char* clip = ImGui::GetClipboardText();
        if (clip) {
            std::snprintf(m_apiKeyBuf, sizeof(m_apiKeyBuf), "%s", clip);
            if (m_onSave) m_onSave();
        }
    }
    ImGui::SameLine();
    if (ImGui::Button(m_showKey ? "Hide" : "Show")) m_showKey = !m_showKey;
    ImGui::SameLine();
    if (ImGui::Button("KB##Key")) m_kbTarget = (m_kbTarget == 1 ? 0 : 1);

    std::vector<std::string> modelsCopy;
    {
        std::lock_guard<std::mutex> lock(m_modelsMutex);
        EnsureDefaultModels(m_models);
        modelsCopy = m_models;
    }
    std::vector<const char*> modelPtrs;
    modelPtrs.reserve(modelsCopy.size());
    for (const auto& m : modelsCopy) modelPtrs.push_back(m.c_str());
    if (m_modelIdx >= static_cast<int>(modelPtrs.size())) m_modelIdx = 0;

    ImGui::Text("Model:"); ImGui::SameLine();
    ImGui::SetNextItemWidth(std::min(210.0f * s, availW * 0.38f));
    if (ImGui::Combo("##GeminiModel", &m_modelIdx, modelPtrs.data(), static_cast<int>(modelPtrs.size()))) {
        if (m_onSave) m_onSave();
    }
    ImGui::SameLine();
    if (ImGui::Button("Tải ds Model") && !busy) {
        FetchModelsAsync();
    }
    if (m_modelIdx == static_cast<int>(modelPtrs.size()) - 1) {
        ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(165.0f * s, availW * 0.32f));
        if (ImGui::InputText("##CustomModel", m_customModelBuf, sizeof(m_customModelBuf))) {
            if (m_onSave) m_onSave();
        }
        ImGui::SameLine();
        if (ImGui::Button("KB##Mod")) m_kbTarget = (m_kbTarget == 2 ? 0 : 2);
    }

    if (m_kbTarget != 0) DrawAiKeyboard(s);

    if (ImGui::Button("Quét máu & bất tử") && !busy) {
        SendPrompt("Hay kiem tra trang thai va viet script Lua bat tu / hoi mau.", scanner, luaEngine, modules);
    }
    ImGui::SameLine();
    if (ImGui::Button("Bật Fly + Viết Script") && !busy) {
        SendPrompt("Hay bat module fly toc do 0.25 va viet script Lua co nut Teleport.", scanner, luaEngine, modules);
    }
    ImGui::SameLine();
    if (ImGui::Button("Xóa Chat")) {
        std::lock_guard<std::mutex> lock(m_chatMutex);
        m_chat.clear();
    }

    ImGui::Text("Prompt:"); ImGui::SameLine();
    ImGui::SetNextItemWidth(std::min(260.0f * s, availW * 0.48f));
    ImGui::InputText("##AiPrompt", m_promptBuf, sizeof(m_promptBuf));
    ImGui::SameLine();
    if (ImGui::Button("KB##Prm")) m_kbTarget = (m_kbTarget == 3 ? 0 : 3);
    ImGui::SameLine();
    if (!busy) {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.16f, 0.65f, 0.40f, 1.0f));
        if (ImGui::Button("Send") && m_promptBuf[0] != '\0') {
            std::string p = m_promptBuf;
            m_promptBuf[0] = '\0';
            SendPrompt(p, scanner, luaEngine, modules);
        }
        ImGui::PopStyleColor();
    } else {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.76f, 0.20f, 0.25f, 1.0f));
        if (ImGui::Button("Stop")) Stop();
        ImGui::PopStyleColor();
    }

    {
        std::lock_guard<std::mutex> lock(m_chatMutex);
        ImGui::TextColored(accent, "> %s", m_statusText.c_str());
    }

    ImGui::BeginChild("##AiChatBox", ImVec2(0, 0), true);
    MenuUI::ApplyTouchScroll();
    std::vector<AiChatMessage> snap;
    {
        std::lock_guard<std::mutex> lock(m_chatMutex);
        snap = m_chat;
    }
    for (const auto& msg : snap) {
        if (msg.role == "You") ImGui::TextColored(ImVec4(0.35f, 0.85f, 0.98f, 1.0f), "You: %s", msg.text.c_str());
        else if (msg.role == "AI") ImGui::TextWrapped("AI: %s", msg.text.c_str());
        else if (msg.role == "Err") ImGui::TextColored(ImVec4(0.95f, 0.40f, 0.40f, 1.0f), "[Error] %s", msg.text.c_str());
        else ImGui::TextDisabled("[%s] %s", msg.role.c_str(), msg.text.c_str());
        ImGui::Separator();
    }
    ImGui::EndChild();
}
