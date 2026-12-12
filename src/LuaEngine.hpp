#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "Features.hpp"

class MemoryScanner;

struct LuaUiWidget {
    enum class Kind { Button, Toggle, Label };
    Kind kind = Kind::Label;
    std::string label;
    bool boolVal = false;
    bool pendingAction = false;
    int callbackId = -1;
};

class LuaEngine {
public:
    LuaEngine() = default;
    ~LuaEngine();

    LuaEngine(const LuaEngine&) = delete;
    LuaEngine& operator=(const LuaEngine&) = delete;

    void RunScript(const std::string& code, MemoryScanner* scanner);
    void Stop();
    bool IsRunning() const { return m_running.load(); }

    void DrawScriptTab(MemoryScanner* scanner);
    void DrawFloatingScriptGui(MemoryScanner* scanner, HitRect& outRect);

    std::string GetScriptText() const { return std::string(m_editorBuf); }
    void SetScriptText(const std::string& text);
    void SetOnSaveCallback(std::function<void()> cb) { m_onSave = std::move(cb); }

private:
    void AppendLog(const std::string& msg);
    void WorkerMain(std::string code, MemoryScanner* scanner);
    void DrawVirtualKeyboard(float s);

    char m_editorBuf[16384] =
        "-- Lua 5.4 + Sol2 (Aether Engine)\n"
        "local p = Game.getLocalPlayer()\n"
        "if p then\n"
        "  local pos = Game.getPosition(p)\n"
        "  Aether.log(string.format(\"Pos: %.2f, %.2f, %.2f\", pos.x, pos.y, pos.z))\n"
        "else\n"
        "  Aether.log(\"Chua co LocalPlayer (hay dat offset hoac dung Aether.writeFloat)\")\n"
        "end\n";

    bool m_showFloatingGui = true;
    bool m_showKeyboard = false;
    bool m_shiftKeyboard = false;

    std::vector<LuaUiWidget> m_widgets;
    std::mutex m_widgetMutex;

    std::vector<std::string> m_logs;
    std::mutex m_logMutex;

    std::function<void()> m_onSave;
    std::atomic<bool> m_running{false};
    std::atomic<bool> m_stopRequested{false};
    std::thread m_worker;
};
