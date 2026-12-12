#pragma once

#include <atomic>
#include <cstdint>
#include <string>
#include <thread>
#include <vector>

class MemoryScanner;
struct HitRect;

struct ClientModuleState {
    // Movement
    std::atomic<bool> flyEnabled{false};
    std::atomic<float> flySpeed{0.15f};
    std::atomic<bool> speedEnabled{false};
    std::atomic<float> speedMultiplier{1.5f};
    std::atomic<bool> airJumpEnabled{false};
    std::atomic<bool> noSlowEnabled{false};
    std::atomic<bool> highJumpEnabled{false};
    std::atomic<float> highJumpPower{1.5f};

    // Combat
    std::atomic<bool> killauraEnabled{false};
    std::atomic<float> killauraRange{4.5f};
    std::atomic<int> killauraCps{12};
    std::atomic<bool> hitboxEnabled{false};
    std::atomic<float> hitboxWidth{1.8f};
    std::atomic<float> hitboxHeight{2.2f};
    std::atomic<bool> reachEnabled{false};
    std::atomic<float> reachDist{5.0f};
    std::atomic<bool> antiKbEnabled{false};
    std::atomic<bool> autoClickerEnabled{false};

    // Visuals
    std::atomic<bool> espEnabled{false};
    std::atomic<bool> xrayEnabled{false};
    std::atomic<bool> fullbrightEnabled{false};
    std::atomic<bool> freecamEnabled{false};
    std::atomic<bool> noHurtCamEnabled{false};
    std::atomic<bool> hudOverlayEnabled{true};

    // Player / Utility
    std::atomic<bool> autoOffhandEnabled{false};
    std::atomic<bool> noFallEnabled{false};
    std::atomic<bool> fastBreakEnabled{false};
    std::atomic<bool> scaffoldEnabled{false};
};

class ClientModules {
public:
    ClientModules() = default;
    ~ClientModules();

    void Tick(MemoryScanner* scanner);
    void DrawClientTab(MemoryScanner* scanner);
    void DrawHudOverlay(MemoryScanner* scanner, HitRect& outLuaGuiRect);
    bool SetModuleFromAI(const std::string& name, bool enabled, float val, float x, float y, float z, MemoryScanner* scanner);
    std::string GetStateSummary() const;

    static std::atomic<uintptr_t> s_hookedYAddr;

    ClientModuleState state;

private:
    bool ResolvePosAddresses(uintptr_t& outX, uintptr_t& outY, uintptr_t& outZ);
    void StartIndependentLockXYZ(float tx, float ty, float tz);
    void InstallCustomSetPosHook(uintptr_t offset);
    void ApplyFlySpeed(MemoryScanner* scanner, bool enable, float speed);
    void DrawMiniNumpad(float s);

    bool m_hookInstalled = false;
    std::atomic<bool> m_isLocking{false};
    std::thread m_lockThread;

    float m_origFlySpeed = 0.05f;
    bool m_hasOrigFlySpeed = false;

    uintptr_t m_clientYAddr = 0;
    std::vector<uintptr_t> m_xyzCandidates;
    int m_candIdx = 0;
    float m_hoverY = 0.0f;
    bool m_hasHoverY = false;
    float m_lastX = 0.0f;
    float m_lastY = 0.0f;
    float m_lastZ = 0.0f;
    bool m_hasLastPos = false;
    double m_lastJumpBoostTime = 0.0;

    char m_tpXBuf[24] = "0";
    char m_tpYBuf[24] = "-60";
    char m_tpZBuf[24] = "0";
    char m_customSetPosOffBuf[24] = "0x02573018";
    int m_tpPadTarget = 0; // 0: off, 1: X, 2: Y, 3: Z

    int m_subCat = 0; // 0: Movement, 1: Combat, 2: Visuals, 3: Player/TP, 4: Offsets
    std::string m_statusText = "Sẵn sàng (Client độc lập)";
};
