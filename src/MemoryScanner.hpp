#pragma once

#include "Storage.hpp"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

class LuaEngine;

enum class ScanType : int {
    Byte = 0,
    Word = 1,
    Dword = 2,
    Qword = 3,
    Float = 4,
    Double = 5
};

enum class ScanCondition : int {
    Exact = 0,
    NotEqual = 1,
    Greater = 2,
    Less = 3,
    Range = 4,
    Changed = 5,
    Unchanged = 6,
    Increased = 7,
    Decreased = 8
};

enum class GGRegionCat : int {
    Ca = 0, // C++ Alloc (Heap/Malloc/Scudo)
    A  = 1, // Anonymous
    Cd = 2, // C++ Data (.so)
    Cb = 3, // C++ BSS
    Jh = 4, // Java Heap (Dalvik/ART)
    S  = 5, // Stack
    As = 6, // Ashmem
    O  = 7  // Other
};

struct MemoryRegion {
    uintptr_t start = 0;
    uintptr_t end = 0;
    std::string permissions;
    std::string name;
    GGRegionCat category = GGRegionCat::O;
    bool selected = false;
};

struct ScanEntry {
    uintptr_t address = 0;
    uint64_t lastRaw = 0;
    int writeTestStatus = 0;
    bool selected = false;
};

struct SavedEntry {
    uintptr_t address = 0;
    ScanType type = ScanType::Float;
    uint64_t freezeRaw = 0;
    bool frozen = false;
    std::string label;
    std::string pointerPath;

    int anchorKind = 0; // 0: None, 1: ModOff, 2: Vtable, 3: Ptr, 4: Sig
    uint64_t anchorBaseOffset = 0;
    int64_t anchorFieldOffset = 0;
    int32_t sig1Off = 0;
    uint32_t sig1Val = 0;
    int32_t sig2Off = 0;
    uint32_t sig2Val = 0;
};

struct PointerHit {
    uintptr_t ptrAddr = 0;
    uintptr_t pointedVal = 0;
    uintptr_t offset = 0;
    bool isStaticMcpe = false;
    uintptr_t mcpeBaseOffset = 0;
};

struct PointerChainResult {
    std::string pathStr;
    std::vector<uintptr_t> offsets;
};

class MemoryScanner {
public:
    MemoryScanner() = default;
    ~MemoryScanner();

    MemoryScanner(const MemoryScanner&) = delete;
    MemoryScanner& operator=(const MemoryScanner&) = delete;

    void RefreshRegions(const std::string& defaultTargetLib = "libminecraftpe.so");
    void ToggleGGCategory(GGRegionCat cat);
    bool IsGGCategoryEnabled(GGRegionCat cat) const { return m_ggCatMask[static_cast<int>(cat)]; }
    void SelectAllRegions(bool selectAll);

    void FirstScan(const std::string& valStr, const std::string& maxStr, ScanType type, ScanCondition cond);
    void NextScan(const std::string& valStr, const std::string& maxStr, ScanType type, ScanCondition cond);
    void ClearResults();

    void PointerSearch(uintptr_t targetAddr, uintptr_t maxOffset);
    void AutoPointerScan(uintptr_t targetAddr, uintptr_t maxOffset, int maxDepth);

    void WriteAllResults(const std::string& valStr, ScanType type);
    void TestWriteCandidate(size_t index, ScanType type);
    void TickFreeze();

    void CaptureAnchor(SavedEntry& entry) const;
    void RelinkSavedAsync(bool forceAll = false);

    uintptr_t GetMcpeBaseAddress() const;
    static bool ParsePointerPath(const std::string& pathStr, std::vector<uintptr_t>& outOffsets);
    uintptr_t ReadPointerPath(uintptr_t baseAddress, const std::vector<uintptr_t>& offsets) const;

    bool SafeRead(uintptr_t address, void* outBuffer, size_t size) const;
    bool SafeWrite(uintptr_t address, const void* inBuffer, size_t size) const;
    bool SafePatch(uintptr_t address, const void* inBuffer, size_t size) const;
    std::string GetScanSummaryForAI(size_t maxItems = 10) const;
    bool SaveOrFreezeAddressForAI(uintptr_t addr, ScanType type, bool freeze, const std::string& valStr, const std::string& label = "");
    void AutoFindVec3Async(float x, float y, float z, std::function<void(uintptr_t yAddr)> onFound = nullptr);

    uintptr_t GetFirstSavedAddress() const;
    std::string GetCopiedAddress() const { return m_copiedAddr; }
    void CopyAddress(uintptr_t addr);

    std::vector<PersistedSavedItem> ExportSaved() const;
    void ImportSaved(const std::vector<PersistedSavedItem>& items);
    void SetOnSaveCallback(std::function<void()> cb) { m_onSave = std::move(cb); }

    void DrawTabContent(int tabIdx, LuaEngine* luaEngine, int& activeTabOut);

    bool IsScanning() const { return m_isScanning.load(); }

private:
    bool IsAddressInValidRegion(uintptr_t address, size_t size) const;
    void JoinWorkerIfNeeded();
    void DrawNumpad(float s);
    void DrawHexNumpad(float s);

    static GGRegionCat ClassifyRegion(const std::string& name);
    static const char* GetCategoryTag(GGRegionCat cat);
    static size_t GetTypeSize(ScanType type);
    static bool ParseRawValue(const std::string& str, ScanType type, uint64_t& outRaw);
    static std::string FormatRawValue(uint64_t raw, ScanType type);
    static bool MatchesCondition(uint64_t currRaw, uint64_t prevRaw, uint64_t valRaw, uint64_t maxRaw,
                                 ScanType type, ScanCondition cond);

    std::vector<MemoryRegion> m_regions;
    mutable std::mutex m_regionsMutex;
    bool m_ggCatMask[8] = { true, true, true, true, false, false, false, false };

    std::vector<ScanEntry> m_results;
    mutable std::mutex m_resultsMutex;

    std::vector<SavedEntry> m_saved;
    mutable std::mutex m_savedMutex;

    std::vector<PointerHit> m_ptrHits;
    std::vector<PointerChainResult> m_ptrChains;
    mutable std::mutex m_ptrMutex;

    std::vector<std::pair<bool, uint64_t>> m_cachedDisplayValues;
    double m_lastRefreshTime = -1.0;

    std::vector<std::pair<bool, uint64_t>> m_savedCachedValues;
    double m_lastSavedRefreshTime = -1.0;

    std::chrono::steady_clock::time_point m_lastFreezeTick{};

    std::thread m_workerThread;
    std::atomic<bool> m_isScanning{false};
    std::atomic<float> m_scanProgress{0.0f};
    bool m_autoRelinkAttempted = false;

    int m_scanTypeIdx = 4; // Float
    int m_condIdx = 0;     // Exact

    char m_valBuf[64] = "0";
    char m_maxBuf[64] = "100";
    char m_writeBuf[64] = "50";
    char m_ptrPathBuf[256] = "base+0x1A2B3C, 0x20, 0x150";

    char m_ptrTargetBuf[32] = "";
    char m_ptrMaxOffBuf[16] = "400";
    int m_ptrDepth = 4; // 1..5
    int m_ptrSubMode = 0; // 0: GG Pointer Search, 1: Auto Static Chain Scan
    std::vector<uintptr_t> m_drillOffsets; // Chuoi offset khi drill-down thu cong trong GG Pointer Search
    uintptr_t m_drillLeafAddr = 0;

    int m_numpadTarget = 0;

    char m_regionSearchBuf[64] = "";
    int m_regionSortIdx = 0;

    uintptr_t m_viewerBase = 0;
    char m_gotoBuf[32] = "";
    std::string m_copiedAddr;

    std::function<void()> m_onSave;
    std::string m_statusText = "San sang";
    std::string m_savedStatusText;
    std::string m_ptrStatusText = "Nhap dia chi Hex de tim Pointer";
    mutable std::mutex m_statusMutex;
    bool m_regionsInitialized = false;
};
