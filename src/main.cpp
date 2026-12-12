#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <android/input.h>
#include <android/keycodes.h>
#include <android/log.h>
#include <jni.h>
#include <dlfcn.h>
#include <pthread.h>
#include <unistd.h>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <string>
#include <vector>

#include "dobby.h"
#include "xdl.h"
#include "Features.hpp"
#include "GameAPI.hpp"
#include "LuaEngine.hpp"
#include "MemoryScanner.hpp"
#include "Menu.hpp"
#include "Roboto-Regular.h"
#include "imgui.h"
#include "imgui_impl_android.h"
#include "imgui_impl_opengl3.h"

struct QueuedTouch {
    float x;
    float y;
    int type; // 0 = move, 1 = down, 2 = up
};

struct QueuedKey {
    int32_t keyCode;
    int32_t action;
    int32_t metaState;
};

GameRuntimeState g_GameState;

using ActorTick_t = void (*)(void* actor, void* blockSource);
static ActorTick_t orig_ActorTick = nullptr;

static void hook_ActorTick(void* actor, void* blockSource) {
    if (actor) {
        uintptr_t ptr = reinterpret_cast<uintptr_t>(actor);
        // Neu chua co localPlayer, tam ghi nhan Actor dau tien (hoac loc theo Vtable/IsLocalPlayer)
        if (g_GameState.localPlayer.load() == 0) {
            g_GameState.localPlayer.store(ptr);
        }
        std::lock_guard<std::mutex> lock(g_GameState.entityMutex);
        if (std::find(g_GameState.entities.begin(), g_GameState.entities.end(), ptr) == g_GameState.entities.end()) {
            if (g_GameState.entities.size() < 256) {
                g_GameState.entities.push_back(ptr);
            }
        }
    }
    if (orig_ActorTick) orig_ActorTick(actor, blockSource);
}

void InitGameHooks(uintptr_t mcpeBase) {
    g_GameState.mcpeBase.store(mcpeBase);
    if (mcpeBase == 0) return;

    if (GameOffsets::FN_ACTOR_TICK != 0) {
        void* fnAddr = reinterpret_cast<void*>(mcpeBase + GameOffsets::FN_ACTOR_TICK);
        DobbyHook(fnAddr, reinterpret_cast<void*>(hook_ActorTick), reinterpret_cast<void**>(&orig_ActorTick));
    }
}

static ClientConfig g_Config;
static PlayerTelemetry g_Telemetry;
static MemoryScanner g_Scanner;
static LuaEngine g_LuaEngine;

static bool g_ImGuiReady = false;
static bool g_UsingInputConsumer = false;
static int g_ScreenW = 0;
static int g_ScreenH = 0;
static int g_EglW = 0;
static int g_EglH = 0;
static bool g_DeferredRelease = false;

static HitRect g_MenuRect{};
static HitRect g_BtnRect{};
static HitRect g_LuaGuiRect{};
static std::atomic<bool> g_BlockTouchGesture{false};
static std::atomic<bool> g_WantTextInput{false};
static bool g_LastWantTextInput = false;

using MotionEvent_offsetLocation_t = void (*)(void* motionEvent, float deltaX, float deltaY);
static MotionEvent_offsetLocation_t pMotionEvent_offsetLocation = nullptr;

static std::mutex g_TouchMutex;
static std::vector<QueuedTouch> g_TouchQueue;

static std::mutex g_KeyMutex;
static std::vector<QueuedKey> g_KeyQueue;

static std::string g_ClipboardCache;

static JavaVM* GetJavaVM() {
    void* artHandle = xdl_open("libart.so", XDL_DEFAULT);
    if (!artHandle) return nullptr;
    using GetCreatedVMs_t = jint (*)(JavaVM**, jsize, jsize*);
    auto pGetVMs = reinterpret_cast<GetCreatedVMs_t>(xdl_sym(artHandle, "JNI_GetCreatedJavaVMs", nullptr));
    xdl_close(artHandle);
    if (!pGetVMs) return nullptr;

    JavaVM* vm = nullptr;
    jsize count = 0;
    if (pGetVMs(&vm, 1, &count) != JNI_OK || count <= 0 || !vm) return nullptr;
    return vm;
}

static void EnsureThreadLooper(JNIEnv* env) {
    jclass looperCls = env->FindClass("android/os/Looper");
    if (!looperCls) return;
    jmethodID myLooper = env->GetStaticMethodID(looperCls, "myLooper", "()Landroid/os/Looper;");
    jmethodID prepare = env->GetStaticMethodID(looperCls, "prepare", "()V");
    if (myLooper && prepare) {
        jobject cur = env->CallStaticObjectMethod(looperCls, myLooper);
        if (!cur) {
            env->CallStaticVoidMethod(looperCls, prepare);
            if (env->ExceptionCheck()) env->ExceptionClear();
        } else {
            env->DeleteLocalRef(cur);
        }
    }
    env->DeleteLocalRef(looperCls);
}

static void AndroidToggleSoftKeyboard(bool show) {
    JavaVM* vm = GetJavaVM();
    if (!vm) return;

    JNIEnv* env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    if (!env) return;
    EnsureThreadLooper(env);

    jclass atCls = env->FindClass("android/app/ActivityThread");
    if (atCls) {
        jmethodID curApp = env->GetStaticMethodID(atCls, "currentApplication", "()Landroid/app/Application;");
        jobject app = curApp ? env->CallStaticObjectMethod(atCls, curApp) : nullptr;
        if (app) {
            jclass ctxCls = env->FindClass("android/content/Context");
            jmethodID getSvc = ctxCls ? env->GetMethodID(ctxCls, "getSystemService", "(Ljava/lang/String;)Ljava/lang/Object;") : nullptr;
            jstring svcName = env->NewStringUTF("input_method");
            jobject imm = getSvc ? env->CallObjectMethod(app, getSvc, svcName) : nullptr;
            if (env->ExceptionCheck()) { env->ExceptionClear(); imm = nullptr; }
            if (imm) {
                jclass immCls = env->FindClass("android/view/inputmethod/InputMethodManager");
                jmethodID toggleMet = immCls ? env->GetMethodID(immCls, "toggleSoftInput", "(II)V") : nullptr;
                if (toggleMet) {
                    env->CallVoidMethod(imm, toggleMet, show ? 2 : 1, 0);
                    if (env->ExceptionCheck()) env->ExceptionClear();
                }
                if (immCls) env->DeleteLocalRef(immCls);
                env->DeleteLocalRef(imm);
            }
            if (svcName) env->DeleteLocalRef(svcName);
            if (ctxCls) env->DeleteLocalRef(ctxCls);
            env->DeleteLocalRef(app);
        }
        env->DeleteLocalRef(atCls);
    }
    if (attached) vm->DetachCurrentThread();
}

static void AndroidSetClipboardText(void*, const char* text) {
    if (!text) return;
    JavaVM* vm = GetJavaVM();
    if (!vm) return;

    JNIEnv* env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    if (!env) return;

    jclass atCls = env->FindClass("android/app/ActivityThread");
    if (atCls) {
        jmethodID curApp = env->GetStaticMethodID(atCls, "currentApplication", "()Landroid/app/Application;");
        jobject app = curApp ? env->CallStaticObjectMethod(atCls, curApp) : nullptr;
        if (app) {
            jclass ctxCls = env->FindClass("android/content/Context");
            jmethodID getSvc = ctxCls ? env->GetMethodID(ctxCls, "getSystemService", "(Ljava/lang/String;)Ljava/lang/Object;") : nullptr;
            jstring svcName = env->NewStringUTF("clipboard");
            jobject cm = getSvc ? env->CallObjectMethod(app, getSvc, svcName) : nullptr;
            if (env->ExceptionCheck()) { env->ExceptionClear(); cm = nullptr; }
            if (cm) {
                jclass cmCls = env->FindClass("android/content/ClipboardManager");
                jclass cdCls = env->FindClass("android/content/ClipData");
                if (cmCls && cdCls) {
                    jmethodID newPlain = env->GetStaticMethodID(cdCls, "newPlainText", "(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Landroid/content/ClipData;");
                    jmethodID setClip = env->GetMethodID(cmCls, "setPrimaryClip", "(Landroid/content/ClipData;)V");
                    if (newPlain && setClip) {
                        jstring lbl = env->NewStringUTF("AetherAddr");
                        jstring txt = env->NewStringUTF(text);
                        jobject clip = env->CallStaticObjectMethod(cdCls, newPlain, lbl, txt);
                        if (clip) {
                            env->CallVoidMethod(cm, setClip, clip);
                            if (env->ExceptionCheck()) env->ExceptionClear();
                            env->DeleteLocalRef(clip);
                        }
                        env->DeleteLocalRef(lbl);
                        env->DeleteLocalRef(txt);
                    }
                }
                if (cmCls) env->DeleteLocalRef(cmCls);
                if (cdCls) env->DeleteLocalRef(cdCls);
                env->DeleteLocalRef(cm);
            }
            if (svcName) env->DeleteLocalRef(svcName);
            if (ctxCls) env->DeleteLocalRef(ctxCls);
            env->DeleteLocalRef(app);
        }
        env->DeleteLocalRef(atCls);
    }
    if (attached) vm->DetachCurrentThread();
}

static const char* AndroidGetClipboardText(void*) {
    g_ClipboardCache.clear();
    JavaVM* vm = GetJavaVM();
    if (!vm) return "";

    JNIEnv* env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return "";
        attached = true;
    }
    if (!env) return "";
    EnsureThreadLooper(env);

    jclass atCls = env->FindClass("android/app/ActivityThread");
    if (atCls) {
        jmethodID curApp = env->GetStaticMethodID(atCls, "currentApplication", "()Landroid/app/Application;");
        jobject app = curApp ? env->CallStaticObjectMethod(atCls, curApp) : nullptr;
        if (app) {
            jclass ctxCls = env->FindClass("android/content/Context");
            jmethodID getSvc = ctxCls ? env->GetMethodID(ctxCls, "getSystemService", "(Ljava/lang/String;)Ljava/lang/Object;") : nullptr;
            jstring svcName = env->NewStringUTF("clipboard");
            jobject cm = getSvc ? env->CallObjectMethod(app, getSvc, svcName) : nullptr;
            if (env->ExceptionCheck()) { env->ExceptionClear(); cm = nullptr; }
            if (cm) {
                jclass cmCls = env->FindClass("android/content/ClipboardManager");
                jmethodID getClip = cmCls ? env->GetMethodID(cmCls, "getPrimaryClip", "()Landroid/content/ClipData;") : nullptr;
                jobject clip = getClip ? env->CallObjectMethod(cm, getClip) : nullptr;
                if (env->ExceptionCheck()) { env->ExceptionClear(); clip = nullptr; }
                if (clip) {
                    jclass cdCls = env->FindClass("android/content/ClipData");
                    jmethodID getCount = cdCls ? env->GetMethodID(cdCls, "getItemCount", "()I") : nullptr;
                    jmethodID getItem = cdCls ? env->GetMethodID(cdCls, "getItemAt", "(I)Landroid/content/ClipData$Item;") : nullptr;
                    if (getCount && getItem && env->CallIntMethod(clip, getCount) > 0) {
                        jobject item = env->CallObjectMethod(clip, getItem, 0);
                        if (item) {
                            jclass itemCls = env->FindClass("android/content/ClipData$Item");
                            jmethodID getText = itemCls ? env->GetMethodID(itemCls, "getText", "()Ljava/lang/CharSequence;") : nullptr;
                            jobject cs = getText ? env->CallObjectMethod(item, getText) : nullptr;
                            if (cs) {
                                jclass csCls = env->FindClass("java/lang/CharSequence");
                                jmethodID toStr = csCls ? env->GetMethodID(csCls, "toString", "()Ljava/lang/String;") : nullptr;
                                jstring jstr = toStr ? static_cast<jstring>(env->CallObjectMethod(cs, toStr)) : nullptr;
                                if (jstr) {
                                    const char* utf = env->GetStringUTFChars(jstr, nullptr);
                                    if (utf) {
                                        g_ClipboardCache = utf;
                                        env->ReleaseStringUTFChars(jstr, utf);
                                    }
                                    env->DeleteLocalRef(jstr);
                                }
                                if (csCls) env->DeleteLocalRef(csCls);
                                env->DeleteLocalRef(cs);
                            }
                            if (itemCls) env->DeleteLocalRef(itemCls);
                            env->DeleteLocalRef(item);
                        }
                    }
                    if (cdCls) env->DeleteLocalRef(cdCls);
                    env->DeleteLocalRef(clip);
                }
                if (cmCls) env->DeleteLocalRef(cmCls);
                env->DeleteLocalRef(cm);
            }
            if (svcName) env->DeleteLocalRef(svcName);
            if (ctxCls) env->DeleteLocalRef(ctxCls);
            env->DeleteLocalRef(app);
        }
        env->DeleteLocalRef(atCls);
    }
    if (attached) vm->DetachCurrentThread();
    return g_ClipboardCache.c_str();
}

static void QueryPhysicalScreenSize() {
    if (g_ScreenW > 0 && g_ScreenH > 0) return;

    JavaVM* vm = GetJavaVM();
    if (!vm) return;

    JNIEnv* env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    if (!env) return;

    jclass resCls = env->FindClass("android/content/res/Resources");
    if (resCls) {
        jmethodID getSys = env->GetStaticMethodID(resCls, "getSystem", "()Landroid/content/res/Resources;");
        jmethodID getDM = env->GetMethodID(resCls, "getDisplayMetrics", "()Landroid/util/DisplayMetrics;");
        if (getSys && getDM) {
            jobject resObj = env->CallStaticObjectMethod(resCls, getSys);
            jobject dmObj = resObj ? env->CallObjectMethod(resObj, getDM) : nullptr;
            if (dmObj) {
                jclass dmCls = env->FindClass("android/util/DisplayMetrics");
                if (dmCls) {
                    jfieldID wFld = env->GetFieldID(dmCls, "widthPixels", "I");
                    jfieldID hFld = env->GetFieldID(dmCls, "heightPixels", "I");
                    if (wFld && hFld) {
                        g_ScreenW = env->GetIntField(dmObj, wFld);
                        g_ScreenH = env->GetIntField(dmObj, hFld);
                    }
                    env->DeleteLocalRef(dmCls);
                }
                env->DeleteLocalRef(dmObj);
            }
            if (resObj) env->DeleteLocalRef(resObj);
        }
        env->DeleteLocalRef(resCls);
    }

    if (attached) vm->DetachCurrentThread();
}

static void GetCoordScale(float& outSX, float& outSY) {
    outSX = 1.0f;
    outSY = 1.0f;
    if (g_ScreenW > 0 && g_ScreenH > 0 && g_EglW > 0 && g_EglH > 0) {
        int physW = g_ScreenW;
        int physH = g_ScreenH;
        if ((g_EglW > g_EglH) != (physW > physH)) {
            std::swap(physW, physH);
        }
        outSX = static_cast<float>(g_EglW) / static_cast<float>(physW);
        outSY = static_cast<float>(g_EglH) / static_cast<float>(physH);
    }
}

static bool IsPointInRect(float x, float y, const HitRect& r) {
    return r.active && x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2;
}

static bool ShouldBlockTouchForGame(float rawX, float rawY, int32_t action) {
    if (!g_ImGuiReady) return false;

    float sx = 1.0f, sy = 1.0f;
    GetCoordScale(sx, sy);
    float x = rawX * sx;
    float y = rawY * sy;

    bool overMenu = g_Config.menuOpen && IsPointInRect(x, y, g_MenuRect);
    bool overBtn = IsPointInRect(x, y, g_BtnRect);
    bool overLua = IsPointInRect(x, y, g_LuaGuiRect);
    bool insideUi = overMenu || overBtn || overLua;

    if (action == AMOTION_EVENT_ACTION_DOWN || action == AMOTION_EVENT_ACTION_POINTER_DOWN) {
        g_BlockTouchGesture.store(insideUi);
        return insideUi;
    }

    bool block = g_BlockTouchGesture.load() || insideUi;
    if (action == AMOTION_EVENT_ACTION_UP || action == AMOTION_EVENT_ACTION_POINTER_UP ||
        action == AMOTION_EVENT_ACTION_CANCEL) {
        g_BlockTouchGesture.store(false);
    }
    return block;
}

static void PushTouchEvent(float x, float y, int type) {
    std::lock_guard<std::mutex> lock(g_TouchMutex);
    if (type == 0 && !g_TouchQueue.empty() && g_TouchQueue.back().type == 0) {
        g_TouchQueue.back().x = x;
        g_TouchQueue.back().y = y;
    } else {
        g_TouchQueue.push_back({x, y, type});
    }
    g_Telemetry.touchCount++;
}

static void DispatchAndroidKeyToImGui(ImGuiIO& io, const QueuedKey& k) {
    bool down = (k.action == AKEY_EVENT_ACTION_DOWN);
    bool shift = (k.metaState & AMETA_SHIFT_ON) != 0;

    switch (k.keyCode) {
        case AKEYCODE_DEL:        io.AddKeyEvent(ImGuiKey_Backspace, down); return;
        case AKEYCODE_FORWARD_DEL:io.AddKeyEvent(ImGuiKey_Delete, down); return;
        case AKEYCODE_ENTER:      io.AddKeyEvent(ImGuiKey_Enter, down); if (down) io.AddInputCharacter('\n'); return;
        case AKEYCODE_TAB:        io.AddKeyEvent(ImGuiKey_Tab, down); if (down) io.AddInputCharacter('\t'); return;
        case AKEYCODE_DPAD_LEFT:  io.AddKeyEvent(ImGuiKey_LeftArrow, down); return;
        case AKEYCODE_DPAD_RIGHT: io.AddKeyEvent(ImGuiKey_RightArrow, down); return;
        case AKEYCODE_DPAD_UP:    io.AddKeyEvent(ImGuiKey_UpArrow, down); return;
        case AKEYCODE_DPAD_DOWN:  io.AddKeyEvent(ImGuiKey_DownArrow, down); return;
        default: break;
    }

    if (!down) return;

    if (k.keyCode >= AKEYCODE_A && k.keyCode <= AKEYCODE_Z) {
        char c = static_cast<char>((shift ? 'A' : 'a') + (k.keyCode - AKEYCODE_A));
        io.AddInputCharacter(static_cast<unsigned int>(c));
    } else if (k.keyCode >= AKEYCODE_0 && k.keyCode <= AKEYCODE_9) {
        static const char shiftedDigits[] = ")!@#$%^&*(";
        char c = shift ? shiftedDigits[k.keyCode - AKEYCODE_0]
                       : static_cast<char>('0' + (k.keyCode - AKEYCODE_0));
        io.AddInputCharacter(static_cast<unsigned int>(c));
    } else if (k.keyCode == AKEYCODE_SPACE) {
        io.AddInputCharacter(' ');
    } else if (k.keyCode == AKEYCODE_MINUS) {
        io.AddInputCharacter(shift ? '_' : '-');
    } else if (k.keyCode == AKEYCODE_EQUALS) {
        io.AddInputCharacter(shift ? '+' : '=');
    } else if (k.keyCode == AKEYCODE_LEFT_BRACKET) {
        io.AddInputCharacter(shift ? '{' : '[');
    } else if (k.keyCode == AKEYCODE_RIGHT_BRACKET) {
        io.AddInputCharacter(shift ? '}' : ']');
    } else if (k.keyCode == AKEYCODE_SEMICOLON) {
        io.AddInputCharacter(shift ? ':' : ';');
    } else if (k.keyCode == AKEYCODE_APOSTROPHE) {
        io.AddInputCharacter(shift ? '"' : '\'');
    } else if (k.keyCode == AKEYCODE_COMMA) {
        io.AddInputCharacter(shift ? '<' : ',');
    } else if (k.keyCode == AKEYCODE_PERIOD) {
        io.AddInputCharacter(shift ? '>' : '.');
    } else if (k.keyCode == AKEYCODE_SLASH) {
        io.AddInputCharacter(shift ? '?' : '/');
    } else if (k.keyCode == AKEYCODE_BACKSLASH) {
        io.AddInputCharacter(shift ? '|' : '\\');
    } else if (k.keyCode == AKEYCODE_GRAVE) {
        io.AddInputCharacter(shift ? '~' : '`');
    }
}

static bool ProcessInputEvent(const AInputEvent* event) {
    if (!event) return false;
    int32_t evType = AInputEvent_getType(event);

    if (evType == AINPUT_EVENT_TYPE_KEY) {
        if (g_WantTextInput.load()) {
            std::lock_guard<std::mutex> lock(g_KeyMutex);
            g_KeyQueue.push_back({
                AKeyEvent_getKeyCode(event),
                AKeyEvent_getAction(event),
                AKeyEvent_getMetaState(event)
            });
        }
        return false;
    }

    if (evType != AINPUT_EVENT_TYPE_MOTION) return false;

    int32_t fullAction = AMotionEvent_getAction(event);
    int32_t action = fullAction & AMOTION_EVENT_ACTION_MASK;
    size_t ptrIdx = static_cast<size_t>((fullAction & AMOTION_EVENT_ACTION_POINTER_INDEX_MASK)
                                        >> AMOTION_EVENT_ACTION_POINTER_INDEX_SHIFT);

    float x = AMotionEvent_getX(event, ptrIdx);
    float y = AMotionEvent_getY(event, ptrIdx);

    if (action == AMOTION_EVENT_ACTION_DOWN || action == AMOTION_EVENT_ACTION_POINTER_DOWN) {
        PushTouchEvent(x, y, 1);
    } else if (action == AMOTION_EVENT_ACTION_UP || action == AMOTION_EVENT_ACTION_POINTER_UP ||
               action == AMOTION_EVENT_ACTION_CANCEL) {
        PushTouchEvent(x, y, 2);
    } else if (action == AMOTION_EVENT_ACTION_MOVE) {
        PushTouchEvent(x, y, 0);
    }

    return ShouldBlockTouchForGame(x, y, action);
}

using initializeMotionEvent_t = void (*)(void* motionEvent, void* inputMessage, void* unused);
static initializeMotionEvent_t orig_initializeMotionEvent = nullptr;

void hook_initializeMotionEvent(void* motionEvent, void* inputMessage, void* unused) {
    orig_initializeMotionEvent(motionEvent, inputMessage, unused);
    if (motionEvent) {
        bool block = ProcessInputEvent(reinterpret_cast<const AInputEvent*>(motionEvent));
        if (block && pMotionEvent_offsetLocation) {
            pMotionEvent_offsetLocation(motionEvent, -10000.0f, -10000.0f);
        }
    }
}

using consume_t = int32_t (*)(void* thiz, void* factory, bool consumeBatches, int64_t frameTime, uint32_t* outSeq, AInputEvent** outEvent);
static consume_t orig_consume = nullptr;

int32_t hook_consume(void* thiz, void* factory, bool consumeBatches, int64_t frameTime, uint32_t* outSeq, AInputEvent** outEvent) {
    int32_t res = orig_consume(thiz, factory, consumeBatches, frameTime, outSeq, outEvent);
    if (res == 0 && outEvent && *outEvent) {
        bool block = ProcessInputEvent(*outEvent);
        if (block && pMotionEvent_offsetLocation && AInputEvent_getType(*outEvent) == AINPUT_EVENT_TYPE_MOTION) {
            pMotionEvent_offsetLocation(*outEvent, -10000.0f, -10000.0f);
        }
    }
    return res;
}

using AInputQueue_getEvent_t = int32_t (*)(AInputQueue*, AInputEvent**);
static AInputQueue_getEvent_t orig_AInputQueue_getEvent = nullptr;

int32_t hook_AInputQueue_getEvent(AInputQueue* queue, AInputEvent** outEvent) {
    int32_t res = orig_AInputQueue_getEvent(queue, outEvent);
    if (!g_UsingInputConsumer && res >= 0 && outEvent && *outEvent) {
        bool block = ProcessInputEvent(*outEvent);
        if (block && pMotionEvent_offsetLocation && AInputEvent_getType(*outEvent) == AINPUT_EVENT_TYPE_MOTION) {
            pMotionEvent_offsetLocation(*outEvent, -10000.0f, -10000.0f);
        }
    }
    return res;
}

using eglSwapBuffers_t = EGLBoolean (*)(EGLDisplay, EGLSurface);
static eglSwapBuffers_t orig_eglSwapBuffers = nullptr;

EGLBoolean hook_eglSwapBuffers(EGLDisplay dpy, EGLSurface surface) {
    EGLint width = 0, height = 0;
    eglQuerySurface(dpy, surface, EGL_WIDTH, &width);
    eglQuerySurface(dpy, surface, EGL_HEIGHT, &height);
    g_EglW = width;
    g_EglH = height;

    if (!g_ImGuiReady && width > 0 && height > 0) {
        QueryPhysicalScreenSize();

        IMGUI_CHECKVERSION();
        ImGui::CreateContext();
        ImGuiIO& io = ImGui::GetIO();
        io.DisplaySize = ImVec2(static_cast<float>(width), static_cast<float>(height));
        io.ConfigWindowsMoveFromTitleBarOnly = true;
        io.IniFilename = nullptr;
        io.SetClipboardTextFn = AndroidSetClipboardText;
        io.GetClipboardTextFn = AndroidGetClipboardText;

        ImGui_ImplAndroid_Init(nullptr);
        ImGui_ImplOpenGL3_Init("#version 300 es");

        io.Fonts->AddFontFromMemoryTTF(Roboto_Regular, sizeof(Roboto_Regular), 24.0f, nullptr, io.Fonts->GetGlyphRangesVietnamese());

        float uiScale = std::clamp(static_cast<float>(height) / 960.0f, 0.90f, 1.15f);
        ThemeConfig defaultTheme;
        MenuUI::ApplyThemeConfig(defaultTheme, uiScale);

        g_ImGuiReady = true;
    }

    if (g_ImGuiReady) {
        ImGuiIO& io = ImGui::GetIO();

        float scaleX = 1.0f, scaleY = 1.0f;
        GetCoordScale(scaleX, scaleY);

        if (g_DeferredRelease) {
            io.MouseDown[0] = false;
            g_DeferredRelease = false;
        }

        std::vector<QueuedTouch> events;
        {
            std::lock_guard<std::mutex> lock(g_TouchMutex);
            events.swap(g_TouchQueue);
        }

        bool sawDownThisFrame = false;
        for (const auto& ev : events) {
            io.MousePos = ImVec2(ev.x * scaleX, ev.y * scaleY);
            if (ev.type == 1) {
                io.MouseDown[0] = true;
                sawDownThisFrame = true;
            } else if (ev.type == 2) {
                if (sawDownThisFrame) {
                    g_DeferredRelease = true;
                } else {
                    io.MouseDown[0] = false;
                }
            }
        }

        std::vector<QueuedKey> keys;
        {
            std::lock_guard<std::mutex> lock(g_KeyMutex);
            keys.swap(g_KeyQueue);
        }
        for (const auto& k : keys) {
            DispatchAndroidKeyToImGui(io, k);
        }

        g_Scanner.TickFreeze();

        ImGui_ImplOpenGL3_NewFrame();
        ImGui_ImplAndroid_NewFrame(width, height);
        ImGui::NewFrame();

        MenuUI::Render(g_Config, g_Telemetry, g_Scanner, g_LuaEngine, g_MenuRect, g_BtnRect, g_LuaGuiRect);

        g_WantTextInput.store(io.WantTextInput);

        ImGui::Render();
        ImGui_ImplOpenGL3_RenderDrawData(ImGui::GetDrawData());
    }

    return orig_eglSwapBuffers(dpy, surface);
}

void* InitThread(void*) {
    void* eglHandle = dlopen("libEGL.so", RTLD_LAZY);
    while (!eglHandle) {
        usleep(100000);
        eglHandle = dlopen("libEGL.so", RTLD_LAZY);
    }

    void* swapAddr = DobbySymbolResolver("libEGL.so", "eglSwapBuffers");
    if (!swapAddr) swapAddr = dlsym(eglHandle, "eglSwapBuffers");
    if (swapAddr) {
        DobbyHook(swapAddr,
                  reinterpret_cast<void*>(hook_eglSwapBuffers),
                  reinterpret_cast<void**>(&orig_eglSwapBuffers));
    }

    const char* initSym = "_ZN7android13InputConsumer21initializeMotionEventEPNS_11MotionEventEPKNS_12InputMessageE";
    const char* consumeSym = "_ZN7android13InputConsumer7consumeEPNS_26InputEventFactoryInterfaceEblPjPPNS_10InputEventE";
    const char* offsetSym = "_ZN7android11MotionEvent14offsetLocationEff";

    void* initAddr = DobbySymbolResolver("/system/lib64/libinput.so", initSym);
    void* consumeAddr = nullptr;

    void* inputHandle = xdl_open("libinput.so", XDL_DEFAULT);
    if (inputHandle) {
        pMotionEvent_offsetLocation = reinterpret_cast<MotionEvent_offsetLocation_t>(
            xdl_sym(inputHandle, offsetSym, nullptr));
        if (!pMotionEvent_offsetLocation) {
            pMotionEvent_offsetLocation = reinterpret_cast<MotionEvent_offsetLocation_t>(
                xdl_dsym(inputHandle, offsetSym, nullptr));
        }

        if (!initAddr) {
            initAddr = xdl_sym(inputHandle, initSym, nullptr);
            if (!initAddr) initAddr = xdl_dsym(inputHandle, initSym, nullptr);
        }
        if (!initAddr) {
            consumeAddr = xdl_sym(inputHandle, consumeSym, nullptr);
            if (!consumeAddr) consumeAddr = xdl_dsym(inputHandle, consumeSym, nullptr);
        }
        xdl_close(inputHandle);
    }

    if (initAddr) {
        DobbyHook(initAddr,
                  reinterpret_cast<void*>(hook_initializeMotionEvent),
                  reinterpret_cast<void**>(&orig_initializeMotionEvent));
        g_UsingInputConsumer = true;
        g_Telemetry.hookStatus = "IC";
    } else if (consumeAddr) {
        DobbyHook(consumeAddr,
                  reinterpret_cast<void*>(hook_consume),
                  reinterpret_cast<void**>(&orig_consume));
        g_UsingInputConsumer = true;
        g_Telemetry.hookStatus = "CON";
    } else {
        void* androidHandle = xdl_open("libandroid.so", XDL_DEFAULT);
        void* getEventAddr = androidHandle ? xdl_sym(androidHandle, "AInputQueue_getEvent", nullptr) : nullptr;
        if (androidHandle) xdl_close(androidHandle);
        if (getEventAddr) {
            DobbyHook(getEventAddr,
                      reinterpret_cast<void*>(hook_AInputQueue_getEvent),
                      reinterpret_cast<void**>(&orig_AInputQueue_getEvent));
            g_Telemetry.hookStatus = "AQ";
        } else {
            g_Telemetry.hookStatus = "NONE";
        }
    }

    // Lay base address cua libminecraftpe.so cho Game API & Dobby hooks
    void* mcpeHandle = xdl_open("libminecraftpe.so", XDL_DEFAULT);
    if (mcpeHandle) {
        xdl_info_t info{};
        if (xdl_info(mcpeHandle, XDL_DI_DLINFO, &info) == 0 && info.dli_fbase) {
            InitGameHooks(reinterpret_cast<uintptr_t>(info.dli_fbase));
        }
        xdl_close(mcpeHandle);
    }

    return nullptr;
}

__attribute__((constructor))
void OnLoad() {
    pthread_t tid;
    pthread_create(&tid, nullptr, InitThread, nullptr);
    pthread_detach(tid);
}
