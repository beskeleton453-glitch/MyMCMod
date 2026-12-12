#pragma once

#include <cstdint>
#include <string>
#include <vector>

struct ThemeConfig {
    int presetIdx = 0;      // 0: Aether Cyber, 1: Crimson Neverlose, 2: Emerald Glass, 3: Custom
    int layoutMode = 0;     // 0: Sidebar, 1: Topbar, 2: Pill/Split
    int language = 0;       // 0: Tieng Viet, 1: English
    float uiScale = 1.0f;   // 0.80 - 1.35
    float rounding = 12.0f; // 0.0 - 20.0
    uint32_t accentCol = 0xFF38BDF8;
    uint32_t bgCol     = 0xF2090D16;
    uint32_t cardCol   = 0xF5111826;
};

struct PersistedSavedItem {
    uintptr_t address = 0;
    int type = 4;
    uint64_t freezeRaw = 0;
    bool frozen = false;
    std::string label;
    std::string pointerPath;

    // Anchor metadata de tu dong tim lai dia chi sau khi thoat game (vuot ASLR)
    // 0: None, 1: ModuleOffset, 2: VtableField, 3: StaticPtrChain, 4: ConstSig
    int anchorKind = 0;
    uint64_t anchorBaseOffset = 0;
    int64_t anchorFieldOffset = 0;
    int32_t sig1Off = 0;
    uint32_t sig1Val = 0;
    int32_t sig2Off = 0;
    uint32_t sig2Val = 0;
};

struct AetherPersistData {
    ThemeConfig theme;
    std::vector<PersistedSavedItem> saved;
    std::string scriptText;
    std::string geminiApiKey;
    std::string geminiModel = "gemini-2.5-flash";
};

namespace Storage {
    std::string GetPackageName();
    std::string GetPrimaryPath();
    std::string GetBackupPath();
    bool SaveAll(const AetherPersistData& data);
    bool LoadAll(AetherPersistData& outData);
    std::string ExportThemeCode(const ThemeConfig& cfg);
    bool ImportThemeCode(const std::string& code, ThemeConfig& outCfg);
}
