#pragma once

#include "Features.hpp"
#include "LuaEngine.hpp"
#include "MemoryScanner.hpp"
#include "Storage.hpp"

namespace MenuUI {
    void ApplyThemeConfig(const ThemeConfig& theme, float baseScale);
    void ApplyTouchScroll();
    bool IsEnglish();
    void InitPersistence(MemoryScanner& scanner, LuaEngine& luaEngine);
    void SavePersistence(const MemoryScanner& scanner, const LuaEngine& luaEngine);
    void Render(ClientConfig& cfg, const PlayerTelemetry& telemetry, MemoryScanner& scanner,
                LuaEngine& luaEngine, HitRect& outMenuRect, HitRect& outBtnRect, HitRect& outLuaGuiRect);
}
