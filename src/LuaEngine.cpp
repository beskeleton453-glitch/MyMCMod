#define SOL_ALL_SAFETIES_ON 1
#include <sol/sol.hpp>

#include "LuaEngine.hpp"
#include "GameAPI.hpp"
#include "MemoryScanner.hpp"
#include "Menu.hpp"
#include "imgui.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace {

uintptr_t ResolveLuaAddr(const sol::object& obj, MemoryScanner* scanner) {
    if (!obj.valid() || obj.get_type() == sol::type::nil) {
        return scanner ? scanner->GetFirstSavedAddress() : 0;
    }

    uintptr_t mcpeBase = g_GameState.mcpeBase.load();
    if (mcpeBase == 0 && scanner) {
        mcpeBase = scanner->GetMcpeBaseAddress();
        if (mcpeBase != 0) g_GameState.mcpeBase.store(mcpeBase);
    }

    uintptr_t addr = 0;
    if (obj.is<std::string>()) {
        std::string s = obj.as<std::string>();
        if (s.find(',') != std::string::npos || s.find('+') != std::string::npos ||
            s.find("base") != std::string::npos || s.find("->") != std::string::npos ||
            s.find(';') != std::string::npos) {
            if (scanner && mcpeBase != 0) {
                std::vector<uintptr_t> offs;
                if (MemoryScanner::ParsePointerPath(s, offs)) {
                    return scanner->ReadPointerPath(mcpeBase, offs);
                }
            }
            return 0;
        }
        if (s.size() > 2 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
            addr = static_cast<uintptr_t>(std::strtoull(s.c_str(), nullptr, 16));
        } else {
            addr = static_cast<uintptr_t>(std::strtoull(s.c_str(), nullptr, 10));
        }
    } else if (obj.is<uintptr_t>()) {
        addr = obj.as<uintptr_t>();
    } else if (obj.is<double>()) {
        addr = static_cast<uintptr_t>(obj.as<double>());
    }

    if (addr == 0) return 0;
    // Tu dong cong base libminecraftpe.so neu nguoi dung truyen offset tuong doi (vd: 0x02573018)
    if (addr < 0x40000000ULL && mcpeBase != 0) {
        return mcpeBase + addr;
    }
    return addr & 0x00FFFFFFFFFFFFFFULL;
}

} // namespace

LuaEngine::~LuaEngine() {
    Stop();
}

void LuaEngine::SetScriptText(const std::string& text) {
    if (text.empty()) return;
    std::snprintf(m_editorBuf, sizeof(m_editorBuf), "%s", text.c_str());
}

void LuaEngine::AppendLog(const std::string& msg) {
    std::lock_guard<std::mutex> lock(m_logMutex);
    m_logs.push_back(msg);
    if (m_logs.size() > 60) {
        m_logs.erase(m_logs.begin());
    }
}

void LuaEngine::Stop() {
    m_stopRequested.store(true);
    m_running.store(false);
    if (m_worker.joinable()) {
        m_worker.join();
    }
}

void LuaEngine::RunScript(const std::string& code, MemoryScanner* scanner) {
    Stop();
    if (m_onSave) m_onSave();

    {
        std::lock_guard<std::mutex> lock(m_widgetMutex);
        m_widgets.clear();
    }

    m_stopRequested.store(false);
    m_running.store(true);
    m_showFloatingGui = true;
    AppendLog("[Lua] Dang chay script...");

    m_worker = std::thread(&LuaEngine::WorkerMain, this, code, scanner);
}

void LuaEngine::WorkerMain(std::string code, MemoryScanner* scanner) {
    try {
        sol::state lua;
        lua.open_libraries(
            sol::lib::base,
            sol::lib::math,
            sol::lib::string,
            sol::lib::table,
            sol::lib::coroutine,
            sol::lib::utf8
        );

        std::vector<sol::protected_function> callbacks;

        // ---------------------------------------------------------
        // 1. Usertype GamePlayer (userdata dai dien cho nguoi choi / entity)
        // ---------------------------------------------------------
        lua.new_usertype<GamePlayer>("GamePlayer",
            "ptr", &GamePlayer::ptr,
            "isValid", &GamePlayer::isValid
        );

        // ---------------------------------------------------------
        // 2. Bang API: Game (Roblox-like API)
        // ---------------------------------------------------------
        sol::table offsTbl = lua.create_named_table("AetherOffsets");
        offsTbl["PlayerFlyingMoveSpeed"] = AetherOffsets::PlayerFlyingMoveSpeed;
        offsTbl["PlayerFlyingTravelComponent"] = AetherOffsets::PlayerFlyingTravelComponent;
        offsTbl["MobMovementFriction"] = AetherOffsets::MobMovementFriction;
        offsTbl["TickLocalPlayerSetPosition"] = AetherOffsets::TickLocalPlayerSetPosition;
        offsTbl["TickSetPositionDimensionChunkMove"] = AetherOffsets::TickSetPositionDimensionChunkMove;
        offsTbl["LevelRendererCamera_render"] = AetherOffsets::LevelRendererCamera_render;
        offsTbl["LevelRendererCamera_render_vtable"] = AetherOffsets::LevelRendererCamera_render_vtable;
        offsTbl["LevelRendererCamera_RenderBlockEntities"] = AetherOffsets::LevelRendererCamera_RenderBlockEntities;
        offsTbl["LevelBuilder_scheduleChunkBuild"] = AetherOffsets::LevelBuilder_scheduleChunkBuild;
        offsTbl["LevelRendererCamera_updatePerChunkFaceSortState"] = AetherOffsets::LevelRendererCamera_updatePerChunkFaceSortState;
        offsTbl["FreeCameraControlledComponent"] = AetherOffsets::FreeCameraControlledComponent;
        offsTbl["ItemUseOnActorInventoryTransaction_handle"] = AetherOffsets::ItemUseOnActorInventoryTransaction_handle;
        offsTbl["_tickActorUpdatePositionAndAABBSystem2"] = AetherOffsets::_tickActorUpdatePositionAndAABBSystem2;
        offsTbl["ItemStackNetManagerServer_OffhandContainer"] = AetherOffsets::ItemStackNetManagerServer_OffhandContainer;

        sol::table game = lua.create_named_table("Game");

        game["getBase"] = []() -> uintptr_t {
            return g_GameState.mcpeBase.load();
        };

        game["setLocalPlayer"] = [scanner](sol::object addrObj) {
            g_GameState.localPlayer.store(ResolveLuaAddr(addrObj, scanner));
        };

        game["setPointerPath"] = [scanner](const std::string& pathStr) -> uintptr_t {
            if (!scanner) return 0;
            std::vector<uintptr_t> offs;
            if (!MemoryScanner::ParsePointerPath(pathStr, offs)) return 0;
            uintptr_t base = g_GameState.mcpeBase.load();
            if (base == 0) base = scanner->GetMcpeBaseAddress();
            uintptr_t resolved = scanner->ReadPointerPath(base, offs);
            if (resolved != 0) {
                g_GameState.localPlayer.store(resolved);
            }
            return resolved;
        };

        game["readPointerPath"] = [scanner](const std::string& pathStr) -> uintptr_t {
            if (!scanner) return 0;
            std::vector<uintptr_t> offs;
            if (!MemoryScanner::ParsePointerPath(pathStr, offs)) return 0;
            uintptr_t base = g_GameState.mcpeBase.load();
            if (base == 0) base = scanner->GetMcpeBaseAddress();
            return scanner->ReadPointerPath(base, offs);
        };

        game["setOffsets"] = [](sol::table tbl) {
            if (tbl["posX"].valid()) g_GameState.offPosX.store(tbl["posX"]);
            if (tbl["posY"].valid()) g_GameState.offPosY.store(tbl["posY"]);
            if (tbl["posZ"].valid()) g_GameState.offPosZ.store(tbl["posZ"]);
            if (tbl["health"].valid()) g_GameState.offHealth.store(tbl["health"]);
            if (tbl["localPlayerPtr"].valid()) g_GameState.offLocalPlayerPtr.store(tbl["localPlayerPtr"]);
        };

        game["getLocalPlayer"] = [scanner](sol::this_state ts) -> sol::object {
            sol::state_view sv(ts);
            uintptr_t lp = g_GameState.localPlayer.load();
            if (lp == 0 && scanner) {
                uintptr_t base = g_GameState.mcpeBase.load();
                uintptr_t ptrOff = g_GameState.offLocalPlayerPtr.load();
                if (base != 0 && ptrOff != 0) {
                    uintptr_t resolved = 0;
                    if (scanner->SafeRead(base + ptrOff, &resolved, sizeof(uintptr_t))) {
                        lp = resolved;
                    }
                }
            }
            if (lp == 0) return sol::nil;
            return sol::make_object(sv, GamePlayer{ lp });
        };

        game["getPosition"] = [scanner](const GamePlayer& player, sol::this_state ts) -> sol::table {
            sol::state_view sv(ts);
            sol::table pos = sv.create_table();
            float x = 0.0f, y = 0.0f, z = 0.0f;
            if (scanner && player.ptr != 0) {
                scanner->SafeRead(player.ptr + g_GameState.offPosX.load(), &x, sizeof(float));
                scanner->SafeRead(player.ptr + g_GameState.offPosY.load(), &y, sizeof(float));
                scanner->SafeRead(player.ptr + g_GameState.offPosZ.load(), &z, sizeof(float));
            }
            pos["x"] = x;
            pos["y"] = y;
            pos["z"] = z;
            return pos;
        };

        game["teleport"] = [scanner](const GamePlayer& player, float x, float y, float z) -> bool {
            if (!scanner || player.ptr == 0) return false;
            bool okX = scanner->SafeWrite(player.ptr + g_GameState.offPosX.load(), &x, sizeof(float));
            bool okY = scanner->SafeWrite(player.ptr + g_GameState.offPosY.load(), &y, sizeof(float));
            bool okZ = scanner->SafeWrite(player.ptr + g_GameState.offPosZ.load(), &z, sizeof(float));
            return okX && okY && okZ;
        };

        game["getEntities"] = [](sol::this_state ts) -> sol::table {
            sol::state_view sv(ts);
            sol::table arr = sv.create_table();
            std::lock_guard<std::mutex> lock(g_GameState.entityMutex);
            int idx = 1;
            for (uintptr_t entPtr : g_GameState.entities) {
                if (entPtr != 0) {
                    arr[idx++] = GamePlayer{ entPtr };
                }
            }
            return arr;
        };

        game["setHealth"] = [scanner](const GamePlayer& player, float value) -> bool {
            if (!scanner || player.ptr == 0) return false;
            uintptr_t hOff = g_GameState.offHealth.load();
            if (hOff == 0) return false;
            return scanner->SafeWrite(player.ptr + hOff, &value, sizeof(float));
        };

        // ---------------------------------------------------------
        // 3. Bang API: Aether (Memory + Dynamic UI + Sleep)
        // ---------------------------------------------------------
        sol::table aether = lua.create_named_table("Aether");

        aether["base"] = [scanner]() -> uintptr_t {
            uintptr_t b = g_GameState.mcpeBase.load();
            if (b == 0 && scanner) {
                b = scanner->GetMcpeBaseAddress();
                if (b != 0) g_GameState.mcpeBase.store(b);
            }
            return b;
        };

        aether["getSaved"] = [scanner]() -> uintptr_t {
            return scanner ? scanner->GetFirstSavedAddress() : 0;
        };

        aether["getCopied"] = [scanner]() -> uintptr_t {
            if (!scanner) return 0;
            std::string cp = scanner->GetCopiedAddress();
            if (cp.empty()) return 0;
            return static_cast<uintptr_t>(std::strtoull(cp.c_str(), nullptr, 16));
        };

        aether["readPointer"] = [scanner](sol::object addrObj) -> uintptr_t {
            if (!scanner) return 0;
            uintptr_t addr = ResolveLuaAddr(addrObj, scanner);
            uint64_t val = 0;
            if (addr != 0 && scanner->SafeRead(addr, &val, sizeof(uint64_t))) {
                return static_cast<uintptr_t>(val & 0x00FFFFFFFFFFFFFFULL);
            }
            return 0;
        };

        aether["writeByte"] = [scanner](sol::object addrObj, int val) -> bool {
            if (!scanner) return false;
            uintptr_t addr = ResolveLuaAddr(addrObj, scanner);
            if (addr == 0) return false;
            uint8_t b = static_cast<uint8_t>(val);
            return scanner->SafeWrite(addr, &b, sizeof(uint8_t));
        };

        aether["readByte"] = [scanner](sol::optional<sol::object> addrObj) -> int {
            if (!scanner) return 0;
            uintptr_t addr = addrObj.has_value() ? ResolveLuaAddr(*addrObj, scanner) : scanner->GetFirstSavedAddress();
            uint8_t b = 0;
            if (addr != 0 && scanner->SafeRead(addr, &b, sizeof(uint8_t))) return static_cast<int>(b);
            return 0;
        };

        aether["writeFloat"] = [scanner](sol::object addrObj, float val) -> bool {
            if (!scanner) return false;
            uintptr_t addr = ResolveLuaAddr(addrObj, scanner);
            if (addr == 0) return false;
            return scanner->SafeWrite(addr, &val, sizeof(float));
        };

        aether["readFloat"] = [scanner](sol::optional<sol::object> addrObj) -> float {
            if (!scanner) return 0.0f;
            uintptr_t addr = addrObj.has_value() ? ResolveLuaAddr(*addrObj, scanner) : scanner->GetFirstSavedAddress();
            float val = 0.0f;
            if (addr != 0 && scanner->SafeRead(addr, &val, sizeof(float))) {
                return val;
            }
            return 0.0f;
        };

        aether["writeDword"] = [scanner](sol::object addrObj, int32_t val) -> bool {
            if (!scanner) return false;
            uintptr_t addr = ResolveLuaAddr(addrObj, scanner);
            if (addr == 0) return false;
            return scanner->SafeWrite(addr, &val, sizeof(int32_t));
        };

        aether["readDword"] = [scanner](sol::optional<sol::object> addrObj) -> int32_t {
            if (!scanner) return 0;
            uintptr_t addr = addrObj.has_value() ? ResolveLuaAddr(*addrObj, scanner) : scanner->GetFirstSavedAddress();
            int32_t val = 0;
            if (addr != 0 && scanner->SafeRead(addr, &val, sizeof(int32_t))) {
                return val;
            }
            return 0;
        };

        aether["createButton"] = [this, &callbacks](const std::string& text, sol::protected_function cb) {
            int id = static_cast<int>(callbacks.size());
            callbacks.push_back(std::move(cb));
            std::lock_guard<std::mutex> lock(m_widgetMutex);
            LuaUiWidget w;
            w.kind = LuaUiWidget::Kind::Button;
            w.label = text;
            w.callbackId = id;
            m_widgets.push_back(std::move(w));
        };

        aether["createToggle"] = [this, &callbacks](const std::string& text, sol::optional<bool> defaultVal, sol::optional<sol::protected_function> cb) -> int {
            int id = -1;
            if (cb.has_value()) {
                id = static_cast<int>(callbacks.size());
                callbacks.push_back(cb.value());
            }
            std::lock_guard<std::mutex> lock(m_widgetMutex);
            int widgetIdx = static_cast<int>(m_widgets.size());
            LuaUiWidget w;
            w.kind = LuaUiWidget::Kind::Toggle;
            w.label = text;
            w.boolVal = defaultVal.value_or(false);
            w.callbackId = id;
            m_widgets.push_back(std::move(w));
            return widgetIdx;
        };

        aether["getToggle"] = [this](int idx) -> bool {
            std::lock_guard<std::mutex> lock(m_widgetMutex);
            if (idx >= 0 && idx < static_cast<int>(m_widgets.size())) {
                return m_widgets[idx].boolVal;
            }
            return false;
        };

        aether["sleep"] = [this](int ms) {
            int remaining = std::clamp(ms, 1, 60000);
            while (remaining > 0 && !m_stopRequested.load()) {
                int step = std::min(remaining, 15);
                std::this_thread::sleep_for(std::chrono::milliseconds(step));
                remaining -= step;
            }
        };

        aether["isRunning"] = [this]() -> bool {
            return !m_stopRequested.load();
        };

        aether["log"] = [this](const std::string& msg) {
            AppendLog("[Lua] " + msg);
        };

        lua.set_function("print", [this](sol::variadic_args va) {
            std::string line;
            for (auto v : va) {
                if (!line.empty()) line += " ";
                if (v.is<std::string>()) line += v.as<std::string>();
                else if (v.is<double>()) line += std::to_string(v.as<double>());
                else if (v.is<bool>()) line += (v.as<bool>() ? "true" : "false");
                else line += "<val>";
            }
            AppendLog("[Lua] " + line);
        });

        sol::protected_function_result res = lua.safe_script(code, sol::script_pass_on_error);
        if (!res.valid()) {
            sol::error err = res;
            AppendLog(std::string("[Loi Cu Phap/Runtime] ") + err.what());
            m_running.store(false);
            return;
        }

        bool hasWidgets = false;
        {
            std::lock_guard<std::mutex> lock(m_widgetMutex);
            hasWidgets = !m_widgets.empty();
        }

        while (hasWidgets && !m_stopRequested.load()) {
            std::vector<std::pair<int, bool>> pending;
            {
                std::lock_guard<std::mutex> lock(m_widgetMutex);
                for (auto& w : m_widgets) {
                    if (w.pendingAction && w.callbackId >= 0) {
                        w.pendingAction = false;
                        pending.push_back({ w.callbackId, w.boolVal });
                    }
                }
            }

            for (auto& item : pending) {
                if (item.first >= 0 && item.first < static_cast<int>(callbacks.size())) {
                    auto cbRes = callbacks[item.first](item.second);
                    if (!cbRes.valid()) {
                        sol::error err = cbRes;
                        AppendLog(std::string("[Loi Callback] ") + err.what());
                    }
                }
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(16));
        }
    } catch (const sol::error& e) {
        AppendLog(std::string("[Lua Sol Error] ") + e.what());
    } catch (const std::exception& e) {
        AppendLog(std::string("[Lua Exception] ") + e.what());
    } catch (...) {
        AppendLog("[Lua Error] Loi khong xac dinh.");
    }

    m_running.store(false);
    AppendLog("[Lua] Da ket thuc.");
}

void LuaEngine::DrawVirtualKeyboard(float s) {
    ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(2.0f, 4.0f));
    ImGui::PushStyleVar(ImGuiStyleVar_ItemSpacing, ImVec2(4.0f, 4.0f));
    float keyH = 32.0f * s;

    auto appendStr = [&](const char* str) {
        size_t curLen = std::strlen(m_editorBuf);
        size_t addLen = std::strlen(str);
        if (curLen + addLen < sizeof(m_editorBuf) - 1) {
            std::strcat(m_editorBuf, str);
            if (m_onSave) m_onSave();
        }
    };

    const char* row1[] = { "1","2","3","4","5","6","7","8","9","0","_","=","<-" };
    const char* row2Lower[] = { "q","w","e","r","t","y","u","i","o","p","(",")" };
    const char* row2Upper[] = { "Q","W","E","R","T","Y","U","I","O","P","{","}" };
    const char* row3Lower[] = { "a","s","d","f","g","h","j","k","l",":","\"","Ent" };
    const char* row3Upper[] = { "A","S","D","F","G","H","J","K","L",";","'","Ent" };
    const char* row4Lower[] = { "Shf","z","x","c","v","b","n","m",",",".","/","+" };
    const char* row4Upper[] = { "Shf","Z","X","C","V","B","N","M","<",">","?","-" };

    ImGui::BeginChild("##LuaVKB", ImVec2(-1.0f, keyH * 5.0f + 46.0f * s), true);
    float availW = ImGui::GetContentRegionAvail().x;
    float sp = ImGui::GetStyle().ItemSpacing.x;

    auto drawRow = [&](const char** keys, int count) {
        float w = (availW - sp * (count - 1)) / static_cast<float>(count);
        for (int i = 0; i < count; ++i) {
            if (i > 0) ImGui::SameLine();
            const char* k = keys[i];
            if (ImGui::Button(k, ImVec2(w, keyH))) {
                if (std::strcmp(k, "<-") == 0) {
                    size_t len = std::strlen(m_editorBuf);
                    if (len > 0) {
                        m_editorBuf[len - 1] = '\0';
                        if (m_onSave) m_onSave();
                    }
                } else if (std::strcmp(k, "Ent") == 0) {
                    appendStr("\n");
                } else if (std::strcmp(k, "Shf") == 0) {
                    m_shiftKeyboard = !m_shiftKeyboard;
                } else {
                    appendStr(k);
                }
            }
        }
    };
    drawRow(row1, 13);
    drawRow(m_shiftKeyboard ? row2Upper : row2Lower, 12);
    drawRow(m_shiftKeyboard ? row3Upper : row3Lower, 12);
    drawRow(m_shiftKeyboard ? row4Upper : row4Lower, 12);

    // Row 5: [ ] * # Space Clear
    float unitW = (availW - sp * 6.0f) / 10.0f;
    if (ImGui::Button("[", ImVec2(unitW, keyH))) appendStr("[");
    ImGui::SameLine();
    if (ImGui::Button("]", ImVec2(unitW, keyH))) appendStr("]");
    ImGui::SameLine();
    if (ImGui::Button("*", ImVec2(unitW, keyH))) appendStr("*");
    ImGui::SameLine();
    if (ImGui::Button("#", ImVec2(unitW, keyH))) appendStr("#");
    ImGui::SameLine();
    if (ImGui::Button("SPACE", ImVec2(unitW * 4.0f, keyH))) appendStr(" ");
    ImGui::SameLine();
    if (ImGui::Button("  ", ImVec2(unitW, keyH))) appendStr("  ");
    ImGui::SameLine();
    ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.65f, 0.20f, 0.24f, 0.90f));
    if (ImGui::Button("CLR", ImVec2(unitW, keyH))) {
        m_editorBuf[0] = '\0';
        if (m_onSave) m_onSave();
    }
    ImGui::PopStyleColor();

    ImGui::EndChild();
    ImGui::PopStyleVar(2);
}

void LuaEngine::DrawScriptTab(MemoryScanner* scanner) {
    bool en = MenuUI::IsEnglish();
    float s = ImGui::GetFontSize() / 24.0f;
    bool running = IsRunning();

    if (running) {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.76f, 0.22f, 0.26f, 1.0f));
        if (ImGui::Button(en ? "Stop" : "Dung")) Stop();
        ImGui::PopStyleColor();
    } else {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.16f, 0.62f, 0.36f, 1.0f));
        if (ImGui::Button("Execute")) RunScript(m_editorBuf, scanner);
        ImGui::PopStyleColor();
    }

    ImGui::SameLine();
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    const bool wasKb = m_showKeyboard;
    if (wasKb) ImGui::PushStyleColor(ImGuiCol_Button, accent);
    if (ImGui::Button(en ? "Keyboard" : "Ban phim")) {
        m_showKeyboard = !m_showKeyboard;
    }
    if (wasKb) ImGui::PopStyleColor();

    ImGui::SameLine();
    if (ImGui::Button("Paste Code")) {
        const char* clip = ImGui::GetClipboardText();
        if (clip && clip[0] != '\0') {
            Stop();
            std::snprintf(m_editorBuf, sizeof(m_editorBuf), "%s", clip);
            if (m_onSave) m_onSave();
            AppendLog("[+] Da dan code tu Clipboard.");
        } else {
            AppendLog("[!] Clipboard trong.");
        }
    }

    ImGui::SameLine();
    if (ImGui::Button("+ Addr")) {
        std::string c = scanner ? scanner->GetCopiedAddress() : "";
        if (!c.empty()) {
            char line[96]{};
            std::snprintf(line, sizeof(line), "\nlocal addr = %s\n", c.c_str());
            if (std::strlen(m_editorBuf) + std::strlen(line) < sizeof(m_editorBuf) - 1) {
                std::strcat(m_editorBuf, line);
            }
            AppendLog(std::string("[+] Da dan: ") + c);
        } else {
            AppendLog("[!] Chua copy dia chi nao.");
        }
    }

    ImGui::SameLine();
    if (ImGui::Button(m_showFloatingGui ? (en ? "Hide GUI" : "An GUI") : (en ? "Show GUI" : "Hien GUI"))) {
        m_showFloatingGui = !m_showFloatingGui;
    }

    float availH = ImGui::GetContentRegionAvail().y;
    float editorH = m_showKeyboard ? std::max(90.0f * s, availH * 0.28f)
                                   : std::max(140.0f * s, availH * 0.62f);

    if (ImGui::InputTextMultiline("##LuaEditor", m_editorBuf, sizeof(m_editorBuf), ImVec2(-1.0f, editorH))) {
        if (m_onSave) m_onSave();
    }

    if (m_showKeyboard) {
        DrawVirtualKeyboard(s);
    }

    ImGui::TextDisabled("> Lua Console:");
    ImGui::BeginChild("##LuaLogs", ImVec2(-1.0f, 0.0f), true);
    MenuUI::ApplyTouchScroll();
    {
        std::lock_guard<std::mutex> lock(m_logMutex);
        for (const auto& l : m_logs) {
            ImGui::TextWrapped("%s", l.c_str());
        }
    }
    ImGui::EndChild();
}

void LuaEngine::DrawFloatingScriptGui(MemoryScanner* scanner, HitRect& outRect) {
    (void)scanner;
    outRect.active = false;
    if (!m_showFloatingGui) return;

    std::lock_guard<std::mutex> lock(m_widgetMutex);
    if (m_widgets.empty()) return;

    float s = ImGui::GetFontSize() / 24.0f;
    ImGuiIO& io = ImGui::GetIO();

    static ImVec2 s_GuiPos(0.0f, 0.0f);
    static bool s_GuiPosInit = false;
    if (!s_GuiPosInit && io.DisplaySize.x > 0.0f) {
        s_GuiPos = ImVec2(io.DisplaySize.x - 280.0f * s, 90.0f * s);
        s_GuiPosInit = true;
    }

    ImGui::SetNextWindowPos(s_GuiPos, ImGuiCond_Always);
    ImGui::SetNextWindowSize(ImVec2(260.0f * s, 0.0f), ImGuiCond_FirstUseEver);
    ImGuiWindowFlags flags = ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoSavedSettings;

    if (ImGui::Begin("Aether Lua GUI###AetherLuaFloatingGui", &m_showFloatingGui, flags)) {
        ImVec2 wp = ImGui::GetWindowPos();
        ImVec2 ws = ImGui::GetWindowSize();
        outRect = { wp.x, wp.y, wp.x + ws.x, wp.y + ws.y, true };

        if (io.MouseDown[0] && ImGui::IsMouseDragging(0, 4.0f) && !ImGui::IsAnyItemActive() &&
            io.MousePos.y >= wp.y && io.MousePos.y <= wp.y + 40.0f * s &&
            io.MousePos.x >= wp.x && io.MousePos.x <= wp.x + ws.x) {
            s_GuiPos.x = std::clamp(s_GuiPos.x + io.MouseDelta.x, 4.0f, std::max(4.0f, io.DisplaySize.x - 100.0f));
            s_GuiPos.y = std::clamp(s_GuiPos.y + io.MouseDelta.y, 4.0f, std::max(4.0f, io.DisplaySize.y - 60.0f));
        }

        for (size_t i = 0; i < m_widgets.size(); ++i) {
            auto& w = m_widgets[i];
            ImGui::PushID(static_cast<int>(i + 8000));
            if (w.kind == LuaUiWidget::Kind::Button) {
                if (ImGui::Button(w.label.c_str(), ImVec2(-1.0f, 0.0f))) {
                    w.pendingAction = true;
                }
            } else if (w.kind == LuaUiWidget::Kind::Toggle) {
                if (ImGui::Checkbox(w.label.c_str(), &w.boolVal)) {
                    w.pendingAction = true;
                }
            } else {
                ImGui::TextWrapped("%s", w.label.c_str());
            }
            ImGui::PopID();
        }
    }
    ImGui::End();
}
