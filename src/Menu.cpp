#include "Menu.hpp"
#include "ClientModules.hpp"
#include "AiAgent.hpp"
#include "imgui.h"
#include "imgui_internal.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace MenuUI {

static ThemeConfig g_Theme;
static float g_BaseScale = 1.0f;
static int g_ActiveTab = 0;
static char g_ThemeCodeBuf[512] = "";
static char g_SettingsStatus[128] = "";
static bool g_PersistLoaded = false;
static ClientModules g_ClientModules;
static AiAgent g_AiAgent;

bool IsEnglish() {
    return g_Theme.language == 1;
}

static ImVec4 ArgbToImVec4(uint32_t argb) {
    float a = ((argb >> 24) & 0xFF) / 255.0f;
    float r = ((argb >> 16) & 0xFF) / 255.0f;
    float g = ((argb >> 8) & 0xFF) / 255.0f;
    float b = (argb & 0xFF) / 255.0f;
    return ImVec4(r, g, b, a);
}

static ThemeConfig GetPresetTheme(int idx) {
    ThemeConfig t;
    t.presetIdx = idx;
    t.language = g_Theme.language;
    if (idx == 0) {
        // 1. Aether Cyber: Sidebar trai + Cyan + Bo tron vua
        t.layoutMode = 0;
        t.uiScale = 1.0f;
        t.rounding = 12.0f;
        t.accentCol = 0xFF38BDF8;
        t.bgCol     = 0xF2090D16;
        t.cardCol   = 0xF5111826;
    } else if (idx == 1) {
        // 2. Crimson Neverlose: Topbar + Do ruc + Goc vuong sac net (2px)
        t.layoutMode = 1;
        t.uiScale = 1.0f;
        t.rounding = 2.0f;
        t.accentCol = 0xFFEF4444;
        t.bgCol     = 0xF707070A;
        t.cardCol   = 0xFA121218;
    } else {
        // 3. Emerald Glass: Compact Pill + Ngoc luc bao + Bo vien cuc tron (18px)
        t.layoutMode = 2;
        t.uiScale = 0.96f;
        t.rounding = 18.0f;
        t.accentCol = 0xFF10B981;
        t.bgCol     = 0xEB0A191E;
        t.cardCol   = 0xF0112830;
    }
    return t;
}

static float SmoothApproach(float current, float target, float speed, float dt) {
    float alpha = std::min(1.0f, dt * speed);
    return current + (target - current) * alpha;
}

void ApplyTouchScroll() {
    ImGuiIO& io = ImGui::GetIO();
    ImGuiWindow* win = ImGui::GetCurrentWindow();
    if (!win) return;

    static ImGuiID s_DragWinId = 0;
    static float s_DragStartY = 0.0f;
    static float s_StartScrollY = 0.0f;
    static bool s_IsScrolling = false;

    // Khong can thiep khi nguoi dung dang keo thanh truot (Scrollbar) ben phai
    ImGuiID sbId = ImGui::GetWindowScrollbarID(win, ImGuiAxis_Y);
    if (ImGui::GetActiveID() == sbId || ImGui::GetHoveredID() == sbId) {
        if (s_DragWinId == win->ID) {
            s_DragWinId = 0;
            s_IsScrolling = false;
        }
        return;
    }

    if (!io.MouseDown[0]) {
        if (s_DragWinId == win->ID) {
            s_DragWinId = 0;
            s_IsScrolling = false;
        }
        return;
    }

    float sbEdgeX = win->Pos.x + win->Size.x - ImGui::GetStyle().ScrollbarSize - 12.0f;
    if (ImGui::IsWindowHovered(ImGuiHoveredFlags_AllowWhenBlockedByActiveItem)) {
        if (io.MouseClicked[0] && io.MousePos.x < sbEdgeX) {
            s_DragWinId = win->ID;
            s_DragStartY = io.MousePos.y;
            s_StartScrollY = ImGui::GetScrollY();
            s_IsScrolling = false;
        }
    }

    if (s_DragWinId == win->ID) {
        float dy = io.MousePos.y - s_DragStartY;
        if (!s_IsScrolling && std::fabs(dy) > 10.0f) {
            s_IsScrolling = true;
            ImGui::ClearActiveID();
        }
        if (s_IsScrolling) {
            ImGui::ClearActiveID();
            float maxY = ImGui::GetScrollMaxY();
            if (maxY > 0.0f) {
                ImGui::SetScrollY(std::clamp(s_StartScrollY - dy, 0.0f, maxY));
            }
        }
    }
}

void ApplyThemeConfig(const ThemeConfig& theme, float baseScale) {
    g_Theme = theme;
    g_Theme.uiScale = std::clamp(g_Theme.uiScale, 0.75f, 1.35f);
    g_Theme.rounding = std::clamp(g_Theme.rounding, 0.0f, 20.0f);
    g_Theme.layoutMode = std::clamp(g_Theme.layoutMode, 0, 2);
    g_Theme.language = std::clamp(g_Theme.language, 0, 1);
    g_BaseScale = baseScale;

    ImGuiStyle& style = ImGui::GetStyle();
    style.WindowRounding    = theme.rounding;
    style.ChildRounding     = std::max(0.0f, theme.rounding - 2.0f);
    style.FrameRounding     = std::max(0.0f, theme.rounding - 3.0f);
    style.GrabRounding      = style.FrameRounding;
    style.PopupRounding     = style.ChildRounding;
    style.ScrollbarRounding = std::max(2.0f, theme.rounding);
    style.ScrollbarSize     = 26.0f;
    style.WindowBorderSize  = (theme.presetIdx == 1) ? 1.8f : 1.2f;
    style.ChildBorderSize   = 1.0f;
    style.WindowPadding     = ImVec2(12.0f, 10.0f);
    style.FramePadding      = ImVec2(10.0f, 8.0f);
    style.ItemSpacing       = ImVec2(8.0f, 8.0f);
    style.CellPadding       = ImVec2(8.0f, 6.0f);

    ImVec4 accent = ArgbToImVec4(theme.accentCol);
    ImVec4 bg     = ArgbToImVec4(theme.bgCol);
    ImVec4 card   = ArgbToImVec4(theme.cardCol);
    ImVec4 frame  = ImVec4(card.x + 0.05f, card.y + 0.05f, card.z + 0.06f, 1.0f);
    ImVec4 hover  = ImVec4(accent.x * 0.45f + card.x * 0.55f,
                           accent.y * 0.45f + card.y * 0.55f,
                           accent.z * 0.45f + card.z * 0.55f, 1.0f);

    ImVec4* colors = style.Colors;
    colors[ImGuiCol_WindowBg]         = bg;
    colors[ImGuiCol_ChildBg]          = card;
    colors[ImGuiCol_PopupBg]          = card;
    colors[ImGuiCol_Border]           = ImVec4(accent.x, accent.y, accent.z, (theme.presetIdx == 1) ? 0.75f : 0.45f);
    colors[ImGuiCol_Button]           = frame;
    colors[ImGuiCol_ButtonHovered]    = hover;
    colors[ImGuiCol_ButtonActive]     = accent;
    colors[ImGuiCol_FrameBg]          = frame;
    colors[ImGuiCol_FrameBgHovered]   = hover;
    colors[ImGuiCol_FrameBgActive]    = ImVec4(accent.x, accent.y, accent.z, 0.65f);
    colors[ImGuiCol_Header]           = ImVec4(accent.x, accent.y, accent.z, 0.70f);
    colors[ImGuiCol_HeaderHovered]    = ImVec4(accent.x, accent.y, accent.z, 0.85f);
    colors[ImGuiCol_HeaderActive]     = accent;
    colors[ImGuiCol_TableHeaderBg]    = ImVec4(card.x + 0.04f, card.y + 0.04f, card.z + 0.06f, 1.0f);
    colors[ImGuiCol_TableRowBg]       = ImVec4(bg.x, bg.y, bg.z, 0.45f);
    colors[ImGuiCol_TableRowBgAlt]    = ImVec4(card.x, card.y, card.z, 0.55f);
    colors[ImGuiCol_CheckMark]        = accent;
    colors[ImGuiCol_SliderGrab]       = accent;
    colors[ImGuiCol_SliderGrabActive] = accent;
    colors[ImGuiCol_ScrollbarBg]      = ImVec4(bg.x, bg.y, bg.z, 0.60f);
    colors[ImGuiCol_ScrollbarGrab]    = ImVec4(accent.x, accent.y, accent.z, 0.55f);
    colors[ImGuiCol_ScrollbarGrabHovered] = accent;
    colors[ImGuiCol_ScrollbarGrabActive]  = accent;
    colors[ImGuiCol_Text]             = ImVec4(0.96f, 0.98f, 1.00f, 1.00f);
    colors[ImGuiCol_TextDisabled]     = ImVec4(0.58f, 0.64f, 0.74f, 1.00f);
    colors[ImGuiCol_Separator]        = ImVec4(accent.x, accent.y, accent.z, 0.30f);

    ImGui::GetIO().FontGlobalScale = baseScale * theme.uiScale;
    std::snprintf(g_ThemeCodeBuf, sizeof(g_ThemeCodeBuf), "%s", Storage::ExportThemeCode(g_Theme).c_str());
}

void InitPersistence(MemoryScanner& scanner, LuaEngine& luaEngine) {
    if (g_PersistLoaded) return;
    g_PersistLoaded = true;

    AetherPersistData data;
    data.theme = GetPresetTheme(0);
    if (Storage::LoadAll(data)) {
        ApplyThemeConfig(data.theme, g_BaseScale);
        scanner.ImportSaved(data.saved);
        if (!data.scriptText.empty()) {
            luaEngine.SetScriptText(data.scriptText);
        }
        if (!data.geminiApiKey.empty()) g_AiAgent.SetApiKey(data.geminiApiKey);
        if (!data.geminiModel.empty()) g_AiAgent.SetModel(data.geminiModel);
    } else {
        ApplyThemeConfig(GetPresetTheme(0), g_BaseScale);
    }

    scanner.SetOnSaveCallback([&scanner, &luaEngine]() {
        SavePersistence(scanner, luaEngine);
    });
    luaEngine.SetOnSaveCallback([&scanner, &luaEngine]() {
        SavePersistence(scanner, luaEngine);
    });
    g_AiAgent.SetOnSaveCallback([&scanner, &luaEngine]() {
        SavePersistence(scanner, luaEngine);
    });
}

void SavePersistence(const MemoryScanner& scanner, const LuaEngine& luaEngine) {
    AetherPersistData data;
    data.theme = g_Theme;
    data.saved = scanner.ExportSaved();
    data.scriptText = luaEngine.GetScriptText();
    data.geminiApiKey = g_AiAgent.GetApiKey();
    data.geminiModel = g_AiAgent.GetModel();
    Storage::SaveAll(data);
}

static void RenderFloatingButton(ClientConfig& cfg, HitRect& outBtnRect) {
    static float s_BtnAnim = 1.0f;
    static ImVec2 s_BtnPos(24.0f, 24.0f);
    static bool s_Holding = false;
    static double s_HoldStart = 0.0;
    static bool s_DragUnlocked = false;

    ImGuiIO& io = ImGui::GetIO();
    s_BtnAnim = SmoothApproach(s_BtnAnim, cfg.menuOpen ? 1.0f : 0.0f, 10.0f, io.DeltaTime);

    ImGui::SetNextWindowPos(s_BtnPos, ImGuiCond_Always);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(6.0f, 6.0f));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, 24.0f);
    ImGui::PushStyleVar(ImGuiStyleVar_FrameRounding, 20.0f);
    ImGui::SetNextWindowBgAlpha(0.92f);

    ImGuiWindowFlags btnFlags = ImGuiWindowFlags_NoTitleBar |
                                ImGuiWindowFlags_AlwaysAutoResize |
                                ImGuiWindowFlags_NoMove |
                                ImGuiWindowFlags_NoSavedSettings;

    if (ImGui::Begin("##AetherFloatingToggle", nullptr, btnFlags)) {
        ImVec2 wp = ImGui::GetWindowPos();
        ImVec2 ws = ImGui::GetWindowSize();
        outBtnRect = {wp.x, wp.y, wp.x + ws.x, wp.y + ws.y, true};

        ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
        ImVec4 idleCol = ImGui::GetStyle().Colors[ImGuiCol_Button];
        ImVec4 btnCol = s_DragUnlocked
            ? ImVec4(0.95f, 0.65f, 0.15f, 1.00f)
            : ImVec4(
                idleCol.x + (accent.x - idleCol.x) * s_BtnAnim,
                idleCol.y + (accent.y - idleCol.y) * s_BtnAnim,
                idleCol.z + (accent.z - idleCol.z) * s_BtnAnim,
                1.00f
            );

        ImGui::PushStyleColor(ImGuiCol_Button, btnCol);
        const char* label = s_DragUnlocked ? " AETHER [MOVE] "
                                           : (cfg.menuOpen ? " AETHER [ON] " : " AETHER [OFF] ");
        ImGui::Button(label);
        ImGui::PopStyleColor();

        double now = ImGui::GetTime();
        bool insideBtn = (io.MousePos.x >= wp.x && io.MousePos.x <= wp.x + ws.x &&
                          io.MousePos.y >= wp.y && io.MousePos.y <= wp.y + ws.y);

        if (io.MouseDown[0]) {
            if (!s_Holding && insideBtn) {
                s_Holding = true;
                s_HoldStart = now;
                s_DragUnlocked = false;
            }
            if (s_Holding) {
                double held = now - s_HoldStart;
                if (held >= 0.45) {
                    s_DragUnlocked = true;
                }
                if (s_DragUnlocked) {
                    s_BtnPos.x = std::clamp(s_BtnPos.x + io.MouseDelta.x, 4.0f,
                                            std::max(4.0f, io.DisplaySize.x - ws.x - 4.0f));
                    s_BtnPos.y = std::clamp(s_BtnPos.y + io.MouseDelta.y, 4.0f,
                                            std::max(4.0f, io.DisplaySize.y - ws.y - 4.0f));
                } else if (held > 0.08) {
                    float pct = static_cast<float>(held / 0.45);
                    ImGui::ProgressBar(pct, ImVec2(ws.x - 12.0f, 4.0f), "");
                }
            }
        } else if (s_Holding) {
            if (!s_DragUnlocked && insideBtn) {
                cfg.menuOpen = !cfg.menuOpen;
            }
            s_Holding = false;
            s_DragUnlocked = false;
        }
    } else {
        outBtnRect.active = false;
    }
    ImGui::End();
    ImGui::PopStyleVar(3);
}

static void DrawSettingsTab(MemoryScanner& scanner, LuaEngine& luaEngine) {
    float s = ImGui::GetFontSize() / 24.0f;
    bool en = IsEnglish();
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];

    ImGui::TextColored(accent, en ? "> Language / Ngon ngu:" : "> Ngôn ngữ / Language:");
    ImGui::SameLine();
    const bool viAct = (g_Theme.language == 0);
    if (viAct) ImGui::PushStyleColor(ImGuiCol_Button, accent);
    if (ImGui::Button("Tiếng Việt")) {
        g_Theme.language = 0;
        SavePersistence(scanner, luaEngine);
    }
    if (viAct) ImGui::PopStyleColor();
    ImGui::SameLine();
    const bool enAct = (g_Theme.language == 1);
    if (enAct) ImGui::PushStyleColor(ImGuiCol_Button, accent);
    if (ImGui::Button("English")) {
        g_Theme.language = 1;
        SavePersistence(scanner, luaEngine);
    }
    if (enAct) ImGui::PopStyleColor();

    ImGui::Separator();
    ImGui::TextColored(accent, en ? "> GUI Presets (3 Distinct Styles):" : "> 3 Giao diện (Khác biệt hoàn toàn):");
    const char* presetNames[] = {
        "1. Aether Cyber (Sidebar)",
        "2. Crimson Neverlose (Topbar)",
        "3. Emerald Glass (Compact)"
    };
    for (int i = 0; i < 3; ++i) {
        if (i > 0) ImGui::SameLine();
        const bool active = (g_Theme.presetIdx == i);
        if (active) ImGui::PushStyleColor(ImGuiCol_Button, accent);
        if (ImGui::Button(presetNames[i])) {
            ThemeConfig t = GetPresetTheme(i);
            ApplyThemeConfig(t, g_BaseScale);
            SavePersistence(scanner, luaEngine);
            std::snprintf(g_SettingsStatus, sizeof(g_SettingsStatus),
                          en ? "Applied preset %d!" : "Đã áp dụng giao diện %d!", i + 1);
        }
        if (active) ImGui::PopStyleColor();
    }

    ImGui::Separator();
    ImGui::TextColored(accent, en ? "> Quick Customize:" : "> Tùy chỉnh nhanh:");
    bool dirty = false;
    const char* layouts[] = { "Sidebar (Left)", "Topbar (Neverlose)", "Compact (Glass)" };
    ImGui::SetNextItemWidth(175.0f * s);
    if (ImGui::Combo(en ? "Layout" : "Bố cục", &g_Theme.layoutMode, layouts, 3)) dirty = true;
    ImGui::SameLine();
    ImGui::SetNextItemWidth(135.0f * s);
    if (ImGui::SliderFloat(en ? "Scale" : "Cỡ chữ", &g_Theme.uiScale, 0.78f, 1.30f, "%.2f")) dirty = true;
    ImGui::SameLine();
    ImGui::SetNextItemWidth(125.0f * s);
    if (ImGui::SliderFloat(en ? "Round" : "Bo góc", &g_Theme.rounding, 0.0f, 20.0f, "%.0f")) dirty = true;

    if (dirty) {
        g_Theme.presetIdx = 3;
        ApplyThemeConfig(g_Theme, g_BaseScale);
        SavePersistence(scanner, luaEngine);
    }

    ImGui::Separator();
    ImGui::TextColored(accent, en ? "> Custom GUI Theme Code:" : "> Tự thiết kế GUI bằng Code:");
    ImGui::TextDisabled("layout=0..2;lang=0..1;scale=1.00;round=12.0;accent=#FF38BDF8;bg=#F2090D16;card=#F5111826;");
    ImGui::SetNextItemWidth(-1.0f);
    ImGui::InputTextMultiline("##ThemeCode", g_ThemeCodeBuf, sizeof(g_ThemeCodeBuf), ImVec2(-1.0f, 65.0f * s));

    if (ImGui::Button(en ? "Apply Code" : "Áp dụng Code")) {
        ThemeConfig custom = g_Theme;
        if (Storage::ImportThemeCode(g_ThemeCodeBuf, custom)) {
            ApplyThemeConfig(custom, g_BaseScale);
            SavePersistence(scanner, luaEngine);
            std::snprintf(g_SettingsStatus, sizeof(g_SettingsStatus),
                          en ? "Applied custom GUI code!" : "Đã áp dụng Code GUI!");
        } else {
            std::snprintf(g_SettingsStatus, sizeof(g_SettingsStatus),
                          en ? "Invalid GUI code!" : "Lỗi: Code GUI không hợp lệ!");
        }
    }
    ImGui::SameLine();
    if (ImGui::Button(en ? "Save All Data" : "Lưu Dữ Liệu")) {
        SavePersistence(scanner, luaEngine);
        std::snprintf(g_SettingsStatus, sizeof(g_SettingsStatus),
                      en ? "Saved all settings & data!" : "Đã lưu Đã Lưu/Script/GUI!");
    }

    if (g_SettingsStatus[0] != '\0') {
        ImGui::TextColored(accent, "> %s", g_SettingsStatus);
    }
    ImGui::TextDisabled("Storage: %s", Storage::GetPrimaryPath().c_str());
}

void Render(ClientConfig& cfg, const PlayerTelemetry& telemetry, MemoryScanner& scanner,
            LuaEngine& luaEngine, HitRect& outMenuRect, HitRect& outBtnRect, HitRect& outLuaGuiRect) {
    (void)telemetry;
    InitPersistence(scanner, luaEngine);
    RenderFloatingButton(cfg, outBtnRect);
    luaEngine.DrawFloatingScriptGui(&scanner, outLuaGuiRect);
    g_ClientModules.Tick(&scanner);
    g_ClientModules.DrawHudOverlay(&scanner, outLuaGuiRect);

    static float s_MenuAnim = 1.0f;
    static ImVec2 s_MenuPos(0.0f, 0.0f);
    static bool s_MenuPosInit = false;

    ImGuiIO& io = ImGui::GetIO();
    s_MenuAnim = SmoothApproach(s_MenuAnim, cfg.menuOpen ? 1.0f : 0.0f, 14.0f, io.DeltaTime);

    if (!cfg.menuOpen && s_MenuAnim < 0.02f) {
        outMenuRect.active = false;
        return;
    }

    float s = ImGui::GetFontSize() / 24.0f;
    float baseW = std::min(io.DisplaySize.x * 0.90f, 980.0f * s);
    float baseH = std::min(io.DisplaySize.y * 0.86f, 640.0f * s);
    float scaleFactor = 0.93f + 0.07f * s_MenuAnim;
    float winW = baseW * scaleFactor;
    float winH = baseH * scaleFactor;

    if (!s_MenuPosInit && io.DisplaySize.x > 0.0f) {
        s_MenuPos = ImVec2((io.DisplaySize.x - winW) * 0.5f, (io.DisplaySize.y - winH) * 0.5f);
        s_MenuPosInit = true;
    }

    ImGui::SetNextWindowSize(ImVec2(winW, winH), ImGuiCond_Always);
    ImGui::SetNextWindowPos(s_MenuPos, ImGuiCond_Always);
    ImGui::PushStyleVar(ImGuiStyleVar_Alpha, std::max(0.01f, s_MenuAnim));

    ImGuiWindowFlags mainFlags = ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoCollapse |
                                 ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoMove;

    if (ImGui::Begin("AetherClient", &cfg.menuOpen, mainFlags)) {
        ImVec2 wp = ImGui::GetWindowPos();
        ImVec2 ws = ImGui::GetWindowSize();
        outMenuRect = {wp.x, wp.y, wp.x + ws.x, wp.y + ws.y, cfg.menuOpen};

        ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
        bool en = IsEnglish();
        float headerH = 38.0f * s;
        float closeBtnW = ImGui::CalcTextSize("  X  ").x + 16.0f * s;

        ImVec2 headerStart = ImGui::GetCursorScreenPos();
        ImGui::TextColored(accent, "AETHER");
        ImGui::SameLine(0.0f, 6.0f * s);
        ImGui::Text("ENGINE v2.1");
        ImGui::SameLine(0.0f, 14.0f * s);
        ImGui::TextDisabled(en ? "FPS: %.0f | Drag here" : "FPS: %.0f | Kéo ở đây", io.Framerate);

        ImGui::SameLine(ImGui::GetWindowContentRegionMax().x - closeBtnW);
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.76f, 0.20f, 0.25f, 0.90f));
        ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(0.92f, 0.26f, 0.30f, 1.00f));
        if (ImGui::Button("X", ImVec2(closeBtnW, 32.0f * s))) {
            cfg.menuOpen = false;
            outMenuRect.active = false;
        }
        ImGui::PopStyleColor(2);

        if (io.MouseDown[0] && ImGui::IsMouseDragging(0, 3.0f) &&
            io.MousePos.y >= wp.y && io.MousePos.y <= headerStart.y + headerH &&
            io.MousePos.x >= wp.x && io.MousePos.x <= wp.x + ws.x - closeBtnW - 24.0f * s) {
            s_MenuPos.x = std::clamp(s_MenuPos.x + io.MouseDelta.x, -ws.x * 0.5f, io.DisplaySize.x - ws.x * 0.5f);
            s_MenuPos.y = std::clamp(s_MenuPos.y + io.MouseDelta.y, 0.0f, io.DisplaySize.y - 60.0f * s);
        }

        ImGui::Separator();

        const char* navVi[] = { "Quét", "Đã Lưu", "Pointer", "Vùng Nhớ", "Xem RAM", "Script", "Client", "AI", "Cài Đặt" };
        const char* navEn[] = { "Scan", "Saved", "Pointer", "Regions", "Viewer", "Script", "Client", "AI", "Settings" };
        const char** navNames = en ? navEn : navVi;
        if (g_ActiveTab > 8) g_ActiveTab = 0;

        auto drawActiveBody = [&]() {
            if (g_ActiveTab < 6) scanner.DrawTabContent(g_ActiveTab, &luaEngine, g_ActiveTab);
            else if (g_ActiveTab == 6) g_ClientModules.DrawClientTab(&scanner);
            else if (g_ActiveTab == 7) g_AiAgent.DrawAiTab(&scanner, &luaEngine, &g_ClientModules);
            else DrawSettingsTab(scanner, luaEngine);
        };

        if (g_Theme.layoutMode == 0) {
            // LAYOUT 0: CYBER SIDEBAR
            float sideW = std::min(148.0f * s, ws.x * 0.22f);
            ImGui::BeginChild("##AetherSidebar", ImVec2(sideW, 0), true);
            for (int i = 0; i < 9; ++i) {
                const bool active = (g_ActiveTab == i);
                if (active) ImGui::PushStyleColor(ImGuiCol_Button, accent);
                if (ImGui::Button(navNames[i], ImVec2(-1.0f, 30.0f * s))) g_ActiveTab = i;
                if (active) ImGui::PopStyleColor();
            }
            ImGui::EndChild();

            ImGui::SameLine();
            ImGui::BeginChild("##AetherBody", ImVec2(0, 0), true);
            drawActiveBody();
            ImGui::EndChild();
        } else if (g_Theme.layoutMode == 1) {
            // LAYOUT 1: CRIMSON NEVERLOSE
            float availW = ImGui::GetContentRegionAvail().x;
            float tabW = (availW - ImGui::GetStyle().ItemSpacing.x * 8.0f) / 9.0f;
            for (int i = 0; i < 9; ++i) {
                if (i > 0) ImGui::SameLine();
                const bool active = (g_ActiveTab == i);
                if (active) ImGui::PushStyleColor(ImGuiCol_Button, accent);
                if (ImGui::Button(navNames[i], ImVec2(tabW, 32.0f * s))) g_ActiveTab = i;
                if (active) ImGui::PopStyleColor();
            }
            ImGui::BeginChild("##CrimsonBody", ImVec2(0, -28.0f * s), true);
            drawActiveBody();
            ImGui::EndChild();
            ImGui::TextColored(accent, "CRIMSON // NEVERLOSE MODE  |  Saved: %zu", scanner.ExportSaved().size());
        } else {
            // LAYOUT 2: EMERALD GLASS
            float availW = ImGui::GetContentRegionAvail().x;
            float tabW = (availW - ImGui::GetStyle().ItemSpacing.x * 8.0f) / 9.0f;
            ImGui::PushStyleVar(ImGuiStyleVar_FrameRounding, 18.0f);
            for (int i = 0; i < 9; ++i) {
                if (i > 0) ImGui::SameLine();
                const bool active = (g_ActiveTab == i);
                if (active) ImGui::PushStyleColor(ImGuiCol_Button, accent);
                if (ImGui::Button(navNames[i], ImVec2(tabW, 0))) g_ActiveTab = i;
                if (active) ImGui::PopStyleColor();
            }
            ImGui::PopStyleVar();
            ImGui::Separator();
            drawActiveBody();
        }
    } else {
        outMenuRect.active = false;
    }
    ImGui::End();
    ImGui::PopStyleVar();
}

} // namespace MenuUI
