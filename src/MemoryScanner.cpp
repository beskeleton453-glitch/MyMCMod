#include "MemoryScanner.hpp"
#include "Menu.hpp"
#include "LuaEngine.hpp"
#include "xdl.h"
#include "imgui.h"
#include "imgui_internal.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <unordered_map>
#include <sys/mman.h>
#include <sys/uio.h>
#include <unistd.h>

namespace {
constexpr size_t kScanBlockSize = 8192;
constexpr size_t kMaxResultsCap = 1500000;
constexpr size_t kMaxDisplayRows = 150;
constexpr uint64_t kArm64PtrMask = 0x00FFFFFFFFFFFFFFULL;

inline uintptr_t UntagPtr(uint64_t raw) {
    return static_cast<uintptr_t>(raw & kArm64PtrMask);
}

const char* kTypeNames[] = { "BYTE (1B)", "WORD (2B)", "DWORD (4B)", "QWORD (8B)", "FLOAT (4B)", "DOUBLE (8B)" };
const char* kCondNamesVi[] = { "= Bang", "!= Khac", "> Lon hon", "< Nho hon", "Khoang", "Da doi", "Khong doi", "Tang len", "Giam xuong" };
const char* kCondNamesEn[] = { "= Equal", "!= NotEq", "> Greater", "< Less", "Range", "Changed", "Unchanged", "Increased", "Decreased" };
const char* kSortNamesVi[] = { "Size: Lon -> Nho", "Size: Nho -> Lon", "Ten: A -> Z", "Ten: Z -> A", "Dia chi (Hex)" };
const char* kSortNamesEn[] = { "Size: High -> Low", "Size: Low -> High", "Name: A -> Z", "Name: Z -> A", "Address (Hex)" };

std::string ToLowerStr(const std::string& s) {
    std::string out = s;
    for (char& c : out) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return out;
}
} // namespace

MemoryScanner::~MemoryScanner() {
    JoinWorkerIfNeeded();
}

void MemoryScanner::JoinWorkerIfNeeded() {
    if (m_workerThread.joinable()) {
        m_workerThread.join();
    }
}

GGRegionCat MemoryScanner::ClassifyRegion(const std::string& name) {
    if (name.find("dalvik") != std::string::npos || name.find("/art") != std::string::npos ||
        name.find("oat") != std::string::npos) {
        return GGRegionCat::Jh;
    }
    if (name.find("libc_malloc") != std::string::npos || name.find("scudo") != std::string::npos ||
        name.find("bionic_alloc") != std::string::npos || name.find("[heap]") != std::string::npos ||
        name.find("jemalloc") != std::string::npos) {
        return GGRegionCat::Ca;
    }
    if (name.find(".bss") != std::string::npos) {
        return GGRegionCat::Cb;
    }
    if (name.find(".so") != std::string::npos) {
        return GGRegionCat::Cd;
    }
    if (name.find("[stack") != std::string::npos) {
        return GGRegionCat::S;
    }
    if (name.find("ashmem") != std::string::npos) {
        return GGRegionCat::As;
    }
    if (name == "[anonymous]" || name.find("anon:") != std::string::npos) {
        return GGRegionCat::A;
    }
    return GGRegionCat::O;
}

const char* MemoryScanner::GetCategoryTag(GGRegionCat cat) {
    switch (cat) {
        case GGRegionCat::Ca: return "Ca";
        case GGRegionCat::A:  return "A";
        case GGRegionCat::Cd: return "Cd";
        case GGRegionCat::Cb: return "Cb";
        case GGRegionCat::Jh: return "Jh";
        case GGRegionCat::S:  return "S";
        case GGRegionCat::As: return "As";
        case GGRegionCat::O:  return "O";
    }
    return "O";
}

size_t MemoryScanner::GetTypeSize(ScanType type) {
    switch (type) {
        case ScanType::Byte: return 1;
        case ScanType::Word: return 2;
        case ScanType::Dword: return 4;
        case ScanType::Qword: return 8;
        case ScanType::Float: return 4;
        case ScanType::Double: return 8;
    }
    return 4;
}

bool MemoryScanner::ParseRawValue(const std::string& str, ScanType type, uint64_t& outRaw) {
    if (str.empty()) return false;
    char* endPtr = nullptr;
    outRaw = 0;

    switch (type) {
        case ScanType::Byte: {
            long v = std::strtol(str.c_str(), &endPtr, 10);
            if (endPtr == str.c_str()) return false;
            uint8_t b = static_cast<uint8_t>(v);
            std::memcpy(&outRaw, &b, 1);
            return true;
        }
        case ScanType::Word: {
            long v = std::strtol(str.c_str(), &endPtr, 10);
            if (endPtr == str.c_str()) return false;
            int16_t w = static_cast<int16_t>(v);
            std::memcpy(&outRaw, &w, 2);
            return true;
        }
        case ScanType::Dword: {
            long long v = std::strtoll(str.c_str(), &endPtr, 10);
            if (endPtr == str.c_str()) return false;
            int32_t d = static_cast<int32_t>(v);
            std::memcpy(&outRaw, &d, 4);
            return true;
        }
        case ScanType::Qword: {
            long long v = std::strtoll(str.c_str(), &endPtr, 10);
            if (endPtr == str.c_str()) return false;
            int64_t q = static_cast<int64_t>(v);
            std::memcpy(&outRaw, &q, 8);
            return true;
        }
        case ScanType::Float: {
            float f = std::strtof(str.c_str(), &endPtr);
            if (endPtr == str.c_str()) return false;
            std::memcpy(&outRaw, &f, 4);
            return true;
        }
        case ScanType::Double: {
            double dbl = std::strtod(str.c_str(), &endPtr);
            if (endPtr == str.c_str()) return false;
            std::memcpy(&outRaw, &dbl, 8);
            return true;
        }
    }
    return false;
}

std::string MemoryScanner::FormatRawValue(uint64_t raw, ScanType type) {
    char buf[64]{};
    switch (type) {
        case ScanType::Byte: {
            uint8_t b = 0;
            std::memcpy(&b, &raw, 1);
            std::snprintf(buf, sizeof(buf), "%u", b);
            break;
        }
        case ScanType::Word: {
            int16_t w = 0;
            std::memcpy(&w, &raw, 2);
            std::snprintf(buf, sizeof(buf), "%d", w);
            break;
        }
        case ScanType::Dword: {
            int32_t d = 0;
            std::memcpy(&d, &raw, 4);
            std::snprintf(buf, sizeof(buf), "%d", d);
            break;
        }
        case ScanType::Qword: {
            int64_t q = 0;
            std::memcpy(&q, &raw, 8);
            std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(q));
            break;
        }
        case ScanType::Float: {
            float f = 0.0f;
            std::memcpy(&f, &raw, 4);
            std::snprintf(buf, sizeof(buf), "%.4g", f);
            break;
        }
        case ScanType::Double: {
            double dbl = 0.0;
            std::memcpy(&dbl, &raw, 8);
            std::snprintf(buf, sizeof(buf), "%.6g", dbl);
            break;
        }
    }
    return std::string(buf);
}

template <typename T>
static bool CompareTyped(T curr, T prev, T val, T maxVal, ScanCondition cond, bool isFloat) {
    if (isFloat && std::isnan(static_cast<double>(curr))) return false;
    constexpr double exactEps = 0.5;
    constexpr double changeEps = 0.005;
    switch (cond) {
        case ScanCondition::Exact:
            return isFloat ? (std::fabs(static_cast<double>(curr) - static_cast<double>(val)) <= exactEps) : (curr == val);
        case ScanCondition::NotEqual:
            return isFloat ? (std::fabs(static_cast<double>(curr) - static_cast<double>(val)) > changeEps) : (curr != val);
        case ScanCondition::Greater:
            return curr > val;
        case ScanCondition::Less:
            return curr < val;
        case ScanCondition::Range:
            return curr >= val && curr <= maxVal;
        case ScanCondition::Changed:
            return isFloat ? (std::fabs(static_cast<double>(curr) - static_cast<double>(prev)) > changeEps) : (curr != prev);
        case ScanCondition::Unchanged:
            return isFloat ? (std::fabs(static_cast<double>(curr) - static_cast<double>(prev)) <= changeEps) : (curr == prev);
        case ScanCondition::Increased:
            return curr > prev;
        case ScanCondition::Decreased:
            return curr < prev;
    }
    return false;
}

bool MemoryScanner::MatchesCondition(uint64_t currRaw, uint64_t prevRaw, uint64_t valRaw, uint64_t maxRaw,
                                     ScanType type, ScanCondition cond) {
    switch (type) {
        case ScanType::Byte: {
            uint8_t c, p, v, m;
            std::memcpy(&c, &currRaw, 1); std::memcpy(&p, &prevRaw, 1);
            std::memcpy(&v, &valRaw, 1);  std::memcpy(&m, &maxRaw, 1);
            return CompareTyped(c, p, v, m, cond, false);
        }
        case ScanType::Word: {
            int16_t c, p, v, m;
            std::memcpy(&c, &currRaw, 2); std::memcpy(&p, &prevRaw, 2);
            std::memcpy(&v, &valRaw, 2);  std::memcpy(&m, &maxRaw, 2);
            return CompareTyped(c, p, v, m, cond, false);
        }
        case ScanType::Dword: {
            int32_t c, p, v, m;
            std::memcpy(&c, &currRaw, 4); std::memcpy(&p, &prevRaw, 4);
            std::memcpy(&v, &valRaw, 4);  std::memcpy(&m, &maxRaw, 4);
            return CompareTyped(c, p, v, m, cond, false);
        }
        case ScanType::Qword: {
            int64_t c, p, v, m;
            std::memcpy(&c, &currRaw, 8); std::memcpy(&p, &prevRaw, 8);
            std::memcpy(&v, &valRaw, 8);  std::memcpy(&m, &maxRaw, 8);
            return CompareTyped(c, p, v, m, cond, false);
        }
        case ScanType::Float: {
            float c, p, v, m;
            std::memcpy(&c, &currRaw, 4); std::memcpy(&p, &prevRaw, 4);
            std::memcpy(&v, &valRaw, 4);  std::memcpy(&m, &maxRaw, 4);
            return CompareTyped(c, p, v, m, cond, true);
        }
        case ScanType::Double: {
            double c, p, v, m;
            std::memcpy(&c, &currRaw, 8); std::memcpy(&p, &prevRaw, 8);
            std::memcpy(&v, &valRaw, 8);  std::memcpy(&m, &maxRaw, 8);
            return CompareTyped(c, p, v, m, cond, true);
        }
    }
    return false;
}

void MemoryScanner::RefreshRegions(const std::string& defaultTargetLib) {
    (void)defaultTargetLib;
    std::vector<MemoryRegion> parsed;
    std::ifstream maps("/proc/self/maps");
    std::string line;

    while (std::getline(maps, line)) {
        std::istringstream iss(line);
        std::string addrRange, perms, offset, dev, inode;
        if (!(iss >> addrRange >> perms >> offset >> dev >> inode)) continue;
        if (perms.find("rw-p") == std::string::npos) continue;

        std::string path;
        std::getline(iss, path);
        size_t firstChar = path.find_first_not_of(" \t");
        std::string name = (firstChar != std::string::npos) ? path.substr(firstChar) : "[anonymous]";

        auto dash = addrRange.find('-');
        if (dash == std::string::npos) continue;

        uintptr_t start = std::stoull(addrRange.substr(0, dash), nullptr, 16);
        uintptr_t end = std::stoull(addrRange.substr(dash + 1), nullptr, 16);
        if (end <= start) continue;

        MemoryRegion reg;
        reg.start = start;
        reg.end = end;
        reg.permissions = perms;
        reg.name = name;
        reg.category = ClassifyRegion(name);
        reg.selected = m_ggCatMask[static_cast<int>(reg.category)];
        parsed.push_back(std::move(reg));
    }

    std::lock_guard<std::mutex> lock(m_regionsMutex);
    m_regions = std::move(parsed);
    m_regionsInitialized = true;
}

void MemoryScanner::ToggleGGCategory(GGRegionCat cat) {
    int idx = static_cast<int>(cat);
    m_ggCatMask[idx] = !m_ggCatMask[idx];
    std::lock_guard<std::mutex> lock(m_regionsMutex);
    for (auto& r : m_regions) {
        if (r.category == cat) r.selected = m_ggCatMask[idx];
    }
}

void MemoryScanner::SelectAllRegions(bool selectAll) {
    for (int i = 0; i < 8; ++i) m_ggCatMask[i] = selectAll;
    std::lock_guard<std::mutex> lock(m_regionsMutex);
    for (auto& r : m_regions) {
        r.selected = selectAll;
    }
}

bool MemoryScanner::IsAddressInValidRegion(uintptr_t address, size_t size) const {
    if (address == 0) return false;
    std::lock_guard<std::mutex> lock(m_regionsMutex);
    for (const auto& reg : m_regions) {
        if (address >= reg.start && (address + size) <= reg.end) {
            return true;
        }
    }
    return false;
}

bool MemoryScanner::SafeRead(uintptr_t address, void* outBuffer, size_t size) const {
    if (!outBuffer || size == 0 || !IsAddressInValidRegion(address, size)) return false;
    struct iovec local{ outBuffer, size };
    struct iovec remote{ reinterpret_cast<void*>(address), size };
    ssize_t n = process_vm_readv(getpid(), &local, 1, &remote, 1, 0);
    return n == static_cast<ssize_t>(size);
}

bool MemoryScanner::SafeWrite(uintptr_t address, const void* inBuffer, size_t size) const {
    if (!inBuffer || size == 0 || !IsAddressInValidRegion(address, size)) return false;
    struct iovec local{ const_cast<void*>(inBuffer), size };
    struct iovec remote{ reinterpret_cast<void*>(address), size };
    ssize_t n = process_vm_writev(getpid(), &local, 1, &remote, 1, 0);
    return n == static_cast<ssize_t>(size);
}

void MemoryScanner::CopyAddress(uintptr_t addr) {
    char buf[32]{};
    std::snprintf(buf, sizeof(buf), "0x%llX", static_cast<unsigned long long>(addr));
    m_copiedAddr = buf;
    ImGui::SetClipboardText(buf);
    std::lock_guard<std::mutex> slock(m_statusMutex);
    m_statusText = std::string("Da copy: ") + buf;
}

uintptr_t MemoryScanner::GetFirstSavedAddress() const {
    std::lock_guard<std::mutex> lock(m_savedMutex);
    if (m_saved.empty()) return 0;
    return m_saved[0].address;
}

std::vector<PersistedSavedItem> MemoryScanner::ExportSaved() const {
    std::lock_guard<std::mutex> lock(m_savedMutex);
    std::vector<PersistedSavedItem> out;
    out.reserve(m_saved.size());
    for (const auto& s : m_saved) {
        PersistedSavedItem p;
        p.address = s.address;
        p.type = static_cast<int>(s.type);
        p.freezeRaw = s.freezeRaw;
        p.frozen = s.frozen;
        p.label = s.label;
        p.pointerPath = s.pointerPath;
        p.anchorKind = s.anchorKind;
        p.anchorBaseOffset = s.anchorBaseOffset;
        p.anchorFieldOffset = s.anchorFieldOffset;
        p.sig1Off = s.sig1Off;
        p.sig1Val = s.sig1Val;
        p.sig2Off = s.sig2Off;
        p.sig2Val = s.sig2Val;
        out.push_back(std::move(p));
    }
    return out;
}

void MemoryScanner::ImportSaved(const std::vector<PersistedSavedItem>& items) {
    {
        std::lock_guard<std::mutex> lock(m_savedMutex);
        m_saved.clear();
        for (const auto& p : items) {
            int t = std::clamp(p.type, 0, 5);
            SavedEntry e;
            e.address = p.address;
            e.type = static_cast<ScanType>(t);
            e.freezeRaw = p.freezeRaw;
            e.frozen = p.frozen;
            e.label = p.label;
            e.pointerPath = p.pointerPath;
            e.anchorKind = p.anchorKind;
            e.anchorBaseOffset = p.anchorBaseOffset;
            e.anchorFieldOffset = p.anchorFieldOffset;
            e.sig1Off = p.sig1Off;
            e.sig1Val = p.sig1Val;
            e.sig2Off = p.sig2Off;
            e.sig2Val = p.sig2Val;
            m_saved.push_back(std::move(e));
        }
    }
    m_autoRelinkAttempted = false;
    m_lastSavedRefreshTime = -1.0;
}

void MemoryScanner::FirstScan(const std::string& valStr, const std::string& maxStr, ScanType type, ScanCondition cond) {
    if (m_isScanning.load()) return;

    uint64_t valRaw = 0, maxRaw = 0;
    bool needsValue = (cond <= ScanCondition::Range);
    if (needsValue && !ParseRawValue(valStr, type, valRaw)) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Loi: Gia tri khong hop le!";
        return;
    }
    if (cond == ScanCondition::Range && !ParseRawValue(maxStr, type, maxRaw)) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Loi: Gia tri Max khong hop le!";
        return;
    }

    JoinWorkerIfNeeded();
    m_isScanning.store(true);
    m_scanProgress.store(0.0f);

    std::vector<MemoryRegion> targetRegions;
    {
        std::lock_guard<std::mutex> rlock(m_regionsMutex);
        for (const auto& r : m_regions) {
            if (r.selected) targetRegions.push_back(r);
        }
    }

    if (targetRegions.empty()) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Chua chon vung nho nao!";
        m_isScanning.store(false);
        return;
    }

    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Dang quet First Scan...";
    }

    m_workerThread = std::thread([this, targetRegions = std::move(targetRegions), valRaw, maxRaw, type, cond]() {
        std::vector<ScanEntry> found;
        found.reserve(4096);

        const size_t typeSize = GetTypeSize(type);
        const size_t step = (typeSize >= 4) ? 4 : typeSize;
        std::vector<uint8_t> buffer(kScanBlockSize);
        const pid_t selfPid = getpid();

        for (size_t rIdx = 0; rIdx < targetRegions.size(); ++rIdx) {
            const auto& reg = targetRegions[rIdx];
            for (uintptr_t addr = reg.start; addr < reg.end; addr += kScanBlockSize) {
                if (found.size() >= kMaxResultsCap) break;

                size_t toRead = std::min(kScanBlockSize, static_cast<size_t>(reg.end - addr));
                if (toRead < typeSize) break;

                struct iovec local{ buffer.data(), toRead };
                struct iovec remote{ reinterpret_cast<void*>(addr), toRead };
                ssize_t bytesRead = process_vm_readv(selfPid, &local, 1, &remote, 1, 0);
                if (bytesRead < static_cast<ssize_t>(typeSize)) continue;

                size_t validBytes = static_cast<size_t>(bytesRead);
                for (size_t off = 0; off + typeSize <= validBytes; off += step) {
                    uint64_t currRaw = 0;
                    std::memcpy(&currRaw, buffer.data() + off, typeSize);
                    if (cond >= ScanCondition::Changed ||
                        MatchesCondition(currRaw, currRaw, valRaw, maxRaw, type, cond)) {
                        found.push_back({ addr + off, currRaw, 0, false });
                        if (found.size() >= kMaxResultsCap) break;
                    }
                }
            }
            m_scanProgress.store(static_cast<float>(rIdx + 1) / static_cast<float>(targetRegions.size()));
            std::this_thread::yield();
            if (found.size() >= kMaxResultsCap) break;
        }

        size_t totalFound = found.size();
        {
            std::lock_guard<std::mutex> lock(m_resultsMutex);
            m_results = std::move(found);
            m_lastRefreshTime = -1.0;
        }

        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            m_statusText = "Hoan tat: " + std::to_string(totalFound) + " ket qua" +
                           (totalFound >= kMaxResultsCap ? " (dat gioi han)" : "");
        }
        m_isScanning.store(false);
    });
}

void MemoryScanner::NextScan(const std::string& valStr, const std::string& maxStr, ScanType type, ScanCondition cond) {
    if (m_isScanning.load()) return;

    uint64_t valRaw = 0, maxRaw = 0;
    if (cond <= ScanCondition::Range && !ParseRawValue(valStr, type, valRaw)) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Loi: Gia tri khong hop le!";
        return;
    }
    if (cond == ScanCondition::Range && !ParseRawValue(maxStr, type, maxRaw)) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Loi: Gia tri Max khong hop le!";
        return;
    }

    JoinWorkerIfNeeded();
    m_isScanning.store(true);
    m_scanProgress.store(0.0f);

    std::vector<ScanEntry> snapshot;
    {
        std::lock_guard<std::mutex> lock(m_resultsMutex);
        snapshot = m_results;
    }

    if (snapshot.empty()) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Chua co ket qua de loc!";
        m_isScanning.store(false);
        return;
    }

    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Dang loc Next Scan...";
    }

    m_workerThread = std::thread([this, snapshot = std::move(snapshot), valRaw, maxRaw, type, cond]() {
        std::vector<ScanEntry> filtered;
        filtered.reserve(snapshot.size() / 4 + 16);
        const size_t typeSize = GetTypeSize(type);

        for (size_t i = 0; i < snapshot.size(); ++i) {
            uint64_t currRaw = 0;
            if (SafeRead(snapshot[i].address, &currRaw, typeSize)) {
                if (MatchesCondition(currRaw, snapshot[i].lastRaw, valRaw, maxRaw, type, cond)) {
                    filtered.push_back({ snapshot[i].address, currRaw, snapshot[i].writeTestStatus, snapshot[i].selected });
                }
            }
            if ((i & 1023) == 0) {
                m_scanProgress.store(static_cast<float>(i + 1) / static_cast<float>(snapshot.size()));
            }
        }

        size_t totalFiltered = filtered.size();
        {
            std::lock_guard<std::mutex> lock(m_resultsMutex);
            m_results = std::move(filtered);
            m_lastRefreshTime = -1.0;
        }

        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            m_statusText = "Con lai: " + std::to_string(totalFiltered) + " dia chi";
        }
        m_isScanning.store(false);
    });
}

void MemoryScanner::ClearResults() {
    if (m_isScanning.load()) return;
    {
        std::lock_guard<std::mutex> lock(m_resultsMutex);
        m_results.clear();
        m_cachedDisplayValues.clear();
        m_lastRefreshTime = -1.0;
    }
    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Da xoa ket qua";
    }
}

void MemoryScanner::WriteAllResults(const std::string& valStr, ScanType type) {
    if (m_isScanning.load()) return;
    uint64_t wRaw = 0;
    if (!ParseRawValue(valStr, type, wRaw)) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Loi: Gia tri ghi khong hop le!";
        return;
    }

    size_t typeSize = GetTypeSize(type);
    std::lock_guard<std::mutex> lock(m_resultsMutex);
    size_t written = 0;
    for (const auto& entry : m_results) {
        if (SafeWrite(entry.address, &wRaw, typeSize)) {
            written++;
        }
    }
    m_lastRefreshTime = -1.0;
    std::lock_guard<std::mutex> slock(m_statusMutex);
    m_statusText = "Da ghi " + std::to_string(written) + " dia chi";
}

void MemoryScanner::TestWriteCandidate(size_t index, ScanType type) {
    uintptr_t addr = 0;
    {
        std::lock_guard<std::mutex> lock(m_resultsMutex);
        if (index >= m_results.size()) return;
        addr = m_results[index].address;
    }

    size_t sz = GetTypeSize(type);
    uint64_t origRaw = 0;
    if (!SafeRead(addr, &origRaw, sz)) return;

    uint64_t testRaw = origRaw;
    if (type == ScanType::Float) {
        float f = 0.0f;
        std::memcpy(&f, &origRaw, 4);
        f += 0.25f;
        std::memcpy(&testRaw, &f, 4);
    } else if (type == ScanType::Dword) {
        int32_t d = 0;
        std::memcpy(&d, &origRaw, 4);
        d += 1;
        std::memcpy(&testRaw, &d, 4);
    } else {
        testRaw += 1;
    }

    SafeWrite(addr, &testRaw, sz);
    std::this_thread::sleep_for(std::chrono::milliseconds(55));

    uint64_t afterRaw = 0;
    int status = -1;
    if (SafeRead(addr, &afterRaw, sz)) {
        if (type == ScanType::Float) {
            float a = 0.0f, t = 0.0f;
            std::memcpy(&a, &afterRaw, 4);
            std::memcpy(&t, &testRaw, 4);
            status = (std::fabs(a - t) < 0.05f) ? 1 : -1;
        } else {
            status = (afterRaw == testRaw) ? 1 : -1;
        }
    }
    if (status == 1) {
        SafeWrite(addr, &origRaw, sz);
    }

    std::lock_guard<std::mutex> lock(m_resultsMutex);
    if (index < m_results.size() && m_results[index].address == addr) {
        m_results[index].writeTestStatus = status;
    }
    m_lastRefreshTime = -1.0;
}

namespace {
struct ModuleMapInfo {
    uintptr_t base = 0;
    std::vector<std::pair<uintptr_t, uintptr_t>> allRanges;
    std::vector<std::pair<uintptr_t, uintptr_t>> rxRanges;
    std::vector<std::pair<uintptr_t, uintptr_t>> roRanges;
    std::vector<std::pair<uintptr_t, uintptr_t>> rwRanges;
};

ModuleMapInfo GetMcpeMapInfo() {
    ModuleMapInfo info;
    std::ifstream maps("/proc/self/maps");
    std::string line;
    while (std::getline(maps, line)) {
        if (line.find("libminecraftpe.so") == std::string::npos) continue;
        std::istringstream iss(line);
        std::string addrRange, perms;
        if (!(iss >> addrRange >> perms)) continue;
        auto dash = addrRange.find('-');
        if (dash == std::string::npos) continue;
        uintptr_t st = std::stoull(addrRange.substr(0, dash), nullptr, 16);
        uintptr_t en = std::stoull(addrRange.substr(dash + 1), nullptr, 16);
        if (en <= st) continue;
        if (info.base == 0) info.base = st;
        info.allRanges.emplace_back(st, en);
        if (perms.find("x") != std::string::npos) {
            info.rxRanges.emplace_back(st, en);
        } else if (perms.find("w") != std::string::npos) {
            info.rwRanges.emplace_back(st, en);
        } else if (perms.find("r") != std::string::npos) {
            info.roRanges.emplace_back(st, en);
        }
    }
    return info;
}

bool InRanges(uintptr_t ptr, const std::vector<std::pair<uintptr_t, uintptr_t>>& ranges) {
    for (const auto& r : ranges) {
        if (ptr >= r.first && ptr < r.second) return true;
    }
    return false;
}

bool IsTrivialDword(uint32_t v) {
    if (v == 0 || v == 0xFFFFFFFF || v == 1 || v == 2 || v == 0x3F800000) return true;
    if (v <= 32) return true;
    // Bo qua nua tren cua con tro 64-bit Android (0x00000070..0x0000007F)
    if (v >= 0x00000060 && v <= 0x0000007F) return true;
    return false;
}
} // namespace

uintptr_t MemoryScanner::GetMcpeBaseAddress() const {
    uintptr_t base = 0;
    void* handle = xdl_open("libminecraftpe.so", XDL_DEFAULT);
    if (handle) {
        xdl_info_t info{};
        if (xdl_info(handle, XDL_DI_DLINFO, &info) == 0 && info.dli_fbase) {
            base = reinterpret_cast<uintptr_t>(info.dli_fbase);
        }
        xdl_close(handle);
    }
    if (base == 0) {
        base = GetMcpeMapInfo().base;
    }
    return base;
}

bool MemoryScanner::ParsePointerPath(const std::string& pathStr, std::vector<uintptr_t>& outOffsets) {
    outOffsets.clear();
    if (pathStr.empty()) return false;

    std::string normalized;
    normalized.reserve(pathStr.size());
    for (size_t i = 0; i < pathStr.size(); ++i) {
        if (pathStr[i] == '-' && i + 1 < pathStr.size() && pathStr[i + 1] == '>') {
            normalized += ',';
            ++i;
        } else if (pathStr[i] == ';' || pathStr[i] == '+') {
            normalized += ',';
        } else {
            normalized += pathStr[i];
        }
    }

    std::istringstream iss(normalized);
    std::string tok;
    while (std::getline(iss, tok, ',')) {
        // Trim whitespace
        size_t a = tok.find_first_not_of(" \t\r\n");
        if (a == std::string::npos) continue;
        size_t b = tok.find_last_not_of(" \t\r\n");
        tok = tok.substr(a, b - a + 1);

        std::string low = ToLowerStr(tok);
        if (low == "base" || low == "libminecraftpe.so" || low == "mcpe") continue;

        char* endPtr = nullptr;
        uintptr_t val = static_cast<uintptr_t>(std::strtoull(tok.c_str(), &endPtr, 16));
        if (endPtr == tok.c_str()) return false;
        outOffsets.push_back(val);
    }
    return !outOffsets.empty();
}

uintptr_t MemoryScanner::ReadPointerPath(uintptr_t baseAddress, const std::vector<uintptr_t>& offsets) const {
    if (baseAddress == 0 || offsets.empty()) return 0;
    uintptr_t cur = baseAddress + offsets[0];
    for (size_t i = 1; i < offsets.size(); ++i) {
        uint64_t rawPtr = 0;
        if (!SafeRead(cur, &rawPtr, sizeof(uint64_t))) {
            return 0;
        }
        uintptr_t nextPtr = UntagPtr(rawPtr);
        if (nextPtr < 0x100000ULL) {
            return 0;
        }
        cur = nextPtr + offsets[i];
    }
    return cur;
}

void MemoryScanner::CaptureAnchor(SavedEntry& entry) const {
    entry.anchorKind = 0;
    entry.anchorBaseOffset = 0;
    entry.anchorFieldOffset = 0;
    entry.sig1Off = 0;
    entry.sig1Val = 0;
    entry.sig2Off = 0;
    entry.sig2Val = 0;

    if (entry.address == 0) return;
    ModuleMapInfo mcpe = GetMcpeMapInfo();
    if (mcpe.base == 0) return;

    // 1. Nam truc tiep trong libminecraftpe.so (.data/.bss) -> Chinh xac 100%
    if (InRanges(entry.address, mcpe.allRanges)) {
        entry.anchorKind = 1;
        entry.anchorBaseOffset = static_cast<uint64_t>(entry.address - mcpe.base);
        return;
    }

    // Thu thap 2 hang so dac trung lan can [-64..+64] (uu tien gia tri khac nhau va khong tam thuong)
    int foundSigs = 0;
    for (int32_t off = -64; off <= 64 && foundSigs < 2; off += 4) {
        if (off == 0) continue;
        uintptr_t p = static_cast<uintptr_t>(static_cast<int64_t>(entry.address) + off);
        uint32_t v = 0;
        if (!SafeRead(p, &v, 4)) continue;
        if (IsTrivialDword(v)) continue;
        // Bo qua nua duoi neu 4 byte ke tiep la nua tren con tro 64-bit
        uint32_t hi = 0;
        if (SafeRead(p + 4, &hi, 4) && hi >= 0x00000060 && hi <= 0x0000007F) continue;
        if (foundSigs == 0) {
            entry.sig1Off = off;
            entry.sig1Val = v;
            foundSigs++;
        } else if (v != entry.sig1Val) {
            entry.sig2Off = off;
            entry.sig2Val = v;
            foundSigs++;
        }
    }

    // 2. Tim Vtable C++ that (tro vao r--p của libminecraftpe.so VA *vt nam trong r-xp code!)
    uintptr_t aligned = entry.address & ~7ULL;
    for (uintptr_t back = 0; back <= 0x500; back += 8) {
        if (aligned < back) break;
        uintptr_t candObj = aligned - back;
        uint64_t vtRaw = 0;
        if (!SafeRead(candObj, &vtRaw, 8)) break;
        uintptr_t vt = UntagPtr(vtRaw);
        if (InRanges(vt, mcpe.roRanges)) {
            uint64_t fn0 = 0, fn1 = 0;
            if (SafeRead(vt, &fn0, 8) &&
                SafeRead(vt + 8, &fn1, 8) &&
                InRanges(UntagPtr(fn0), mcpe.rxRanges) &&
                InRanges(UntagPtr(fn1), mcpe.rxRanges)) {
                entry.anchorKind = 2;
                entry.anchorBaseOffset = static_cast<uint64_t>(vt - mcpe.base);
                entry.anchorFieldOffset = static_cast<int64_t>(entry.address - candObj);
                return;
            }
        }
    }

    // 3. Tim con tro tinh trong .data/.bss (rw-p) tro gan struct (< 0x400 byte)
    const pid_t selfPid = getpid();
    std::vector<uint8_t> buf(kScanBlockSize);
    for (const auto& r : mcpe.rwRanges) {
        for (uintptr_t a = r.first; a < r.second; a += kScanBlockSize) {
            size_t toRead = std::min(kScanBlockSize, static_cast<size_t>(r.second - a));
            if (toRead < 8) break;
            struct iovec local{ buf.data(), toRead };
            struct iovec remote{ reinterpret_cast<void*>(a), toRead };
            ssize_t n = process_vm_readv(selfPid, &local, 1, &remote, 1, 0);
            if (n < 8) continue;
            for (size_t off = 0; off + 8 <= static_cast<size_t>(n); off += 8) {
                uint64_t ptrRaw = 0;
                std::memcpy(&ptrRaw, buf.data() + off, 8);
                uintptr_t ptr = UntagPtr(ptrRaw);
                if (ptr >= 0x100000ULL && ptr <= entry.address && (entry.address - ptr) <= 0x400) {
                    entry.anchorKind = 3;
                    entry.anchorBaseOffset = static_cast<uint64_t>((a + off) - mcpe.base);
                    entry.anchorFieldOffset = static_cast<int64_t>(entry.address - ptr);
                    return;
                }
            }
        }
    }

    // 4. Fallback: Chi luu ConstSig khi co du 2 hang so khac nhau
    if (entry.sig1Val != 0 && entry.sig2Val != 0) {
        entry.anchorKind = 4;
    }
}

void MemoryScanner::RelinkSavedAsync(bool forceAll) {
    if (m_isScanning.load()) return;

    std::vector<SavedEntry> snap;
    {
        std::lock_guard<std::mutex> lock(m_savedMutex);
        snap = m_saved;
    }
    if (snap.empty()) return;

    bool anyNeedsRelink = false;
    for (const auto& item : snap) {
        if (!item.pointerPath.empty() || item.anchorKind != 0) {
            uint64_t dummy = 0;
            if (forceAll || !SafeRead(item.address, &dummy, GetTypeSize(item.type))) {
                anyNeedsRelink = true;
                break;
            }
        }
    }
    if (!anyNeedsRelink) return;

    JoinWorkerIfNeeded();
    m_isScanning.store(true);
    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_savedStatusText = "Dang tim lai dia chi chinh xac...";
    }

    m_workerThread = std::thread([this, snap = std::move(snap), forceAll]() mutable {
        ModuleMapInfo mcpe = GetMcpeMapInfo();
        uintptr_t xdlBase = GetMcpeBaseAddress();
        if (mcpe.base == 0) mcpe.base = xdlBase;
        size_t relinkedCount = 0;
        const pid_t selfPid = getpid();

        if (mcpe.base != 0) {
            std::vector<size_t> needHeapScan;
            for (size_t i = 0; i < snap.size(); ++i) {
                auto& item = snap[i];
                uint64_t dummy = 0;
                if (!forceAll && SafeRead(item.address, &dummy, GetTypeSize(item.type))) {
                    continue;
                }
                if (!item.pointerPath.empty()) {
                    std::vector<uintptr_t> offs;
                    if (ParsePointerPath(item.pointerPath, offs)) {
                        uintptr_t resolved = ReadPointerPath(mcpe.base, offs);
                        if (resolved != 0 && SafeRead(resolved, &dummy, GetTypeSize(item.type))) {
                            item.address = resolved;
                            relinkedCount++;
                            continue;
                        }
                    }
                }
                if (item.anchorKind == 1) {
                    uintptr_t newA = mcpe.base + static_cast<uintptr_t>(item.anchorBaseOffset);
                    if (SafeRead(newA, &dummy, GetTypeSize(item.type))) {
                        item.address = newA;
                        relinkedCount++;
                    }
                } else if (item.anchorKind == 3) {
                    uintptr_t ptrLoc = mcpe.base + static_cast<uintptr_t>(item.anchorBaseOffset);
                    uint64_t objBaseRaw = 0;
                    uintptr_t objBase = 0;
                    if (SafeRead(ptrLoc, &objBaseRaw, 8) && (objBase = UntagPtr(objBaseRaw)) >= 0x100000ULL) {
                        uintptr_t newA = static_cast<uintptr_t>(static_cast<int64_t>(objBase) + item.anchorFieldOffset);
                        if (SafeRead(newA, &dummy, GetTypeSize(item.type))) {
                            if (item.sig1Val != 0) {
                                uint32_t s1 = 0;
                                uintptr_t s1A = static_cast<uintptr_t>(static_cast<int64_t>(newA) + item.sig1Off);
                                if (!SafeRead(s1A, &s1, 4) || s1 != item.sig1Val) continue;
                            }
                            item.address = newA;
                            relinkedCount++;
                        }
                    }
                } else if (item.anchorKind == 2 || item.anchorKind == 4) {
                    needHeapScan.push_back(i);
                }
            }

            if (!needHeapScan.empty()) {
                std::vector<MemoryRegion> heapRegs;
                {
                    std::lock_guard<std::mutex> rlock(m_regionsMutex);
                    for (const auto& r : m_regions) {
                        if (r.category == GGRegionCat::Ca || r.category == GGRegionCat::A) {
                            heapRegs.push_back(r);
                        }
                    }
                }

                // Thu thap tat ca ung vien khop nghiem ngat, sau do cham diem chon ung vien dung nhat
                std::vector<std::vector<uintptr_t>> candidates(needHeapScan.size());
                std::vector<uint8_t> buf(kScanBlockSize);

                for (const auto& reg : heapRegs) {
                    for (uintptr_t a = reg.start; a < reg.end; a += kScanBlockSize) {
                        size_t toRead = std::min(kScanBlockSize, static_cast<size_t>(reg.end - a));
                        if (toRead < 8) break;
                        struct iovec local{ buf.data(), toRead };
                        struct iovec remote{ reinterpret_cast<void*>(a), toRead };
                        ssize_t n = process_vm_readv(selfPid, &local, 1, &remote, 1, 0);
                        if (n < 8) continue;

                        for (size_t k = 0; k < needHeapScan.size(); ++k) {
                            if (candidates[k].size() >= 64) continue;
                            const auto& item = snap[needHeapScan[k]];

                            if (item.anchorKind == 2) {
                                uint64_t targetVt = static_cast<uint64_t>(mcpe.base) + item.anchorBaseOffset;
                                for (size_t off = 0; off + 8 <= static_cast<size_t>(n); off += 8) {
                                    uint64_t valRaw = 0;
                                    std::memcpy(&valRaw, buf.data() + off, 8);
                                    if (UntagPtr(valRaw) == targetVt) {
                                        uintptr_t candAddr = static_cast<uintptr_t>(static_cast<int64_t>(a + off) + item.anchorFieldOffset);
                                        uint64_t testVal = 0;
                                        if (!SafeRead(candAddr, &testVal, GetTypeSize(item.type))) continue;
                                        if (item.sig1Val != 0) {
                                            uint32_t s1 = 0;
                                            uintptr_t s1A = static_cast<uintptr_t>(static_cast<int64_t>(candAddr) + item.sig1Off);
                                            if (!SafeRead(s1A, &s1, 4) || s1 != item.sig1Val) continue;
                                        }
                                        if (item.sig2Val != 0) {
                                            uint32_t s2 = 0;
                                            uintptr_t s2A = static_cast<uintptr_t>(static_cast<int64_t>(candAddr) + item.sig2Off);
                                            if (!SafeRead(s2A, &s2, 4) || s2 != item.sig2Val) continue;
                                        }
                                        candidates[k].push_back(candAddr);
                                        if (candidates[k].size() >= 64) break;
                                    }
                                }
                            } else if (item.anchorKind == 4 && item.sig1Val != 0 && item.sig2Val != 0) {
                                for (size_t off = 0; off + 4 <= static_cast<size_t>(n); off += 4) {
                                    uint32_t v = 0;
                                    std::memcpy(&v, buf.data() + off, 4);
                                    if (v == item.sig1Val) {
                                        uintptr_t candAddr = static_cast<uintptr_t>(static_cast<int64_t>(a + off) - item.sig1Off);
                                        uint32_t v2 = 0;
                                        uintptr_t s2A = static_cast<uintptr_t>(static_cast<int64_t>(candAddr) + item.sig2Off);
                                        if (SafeRead(s2A, &v2, 4) && v2 == item.sig2Val) {
                                            candidates[k].push_back(candAddr);
                                            if (candidates[k].size() >= 64) break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    std::this_thread::yield();
                }

                for (size_t k = 0; k < needHeapScan.size(); ++k) {
                    auto& item = snap[needHeapScan[k]];
                    const auto& cands = candidates[k];
                    // Neu Kind 4 co qua nhieu ket qua trung lap (>= 16), khong ghi de bua
                    if (cands.empty() || (item.anchorKind == 4 && cands.size() >= 16)) {
                        continue;
                    }
                    uintptr_t bestAddr = cands[0];
                    if (item.type == ScanType::Float && cands.size() > 1) {
                        float savedF = 0.0f;
                        std::memcpy(&savedF, &item.freezeRaw, 4);
                        double bestDiff = 1e18;
                        for (uintptr_t ca : cands) {
                            float cf = 0.0f;
                            if (SafeRead(ca, &cf, 4) && std::isfinite(cf)) {
                                double d = std::fabs(static_cast<double>(cf) - static_cast<double>(savedF));
                                if (d < bestDiff) {
                                    bestDiff = d;
                                    bestAddr = ca;
                                }
                            }
                        }
                    }
                    item.address = bestAddr;
                    relinkedCount++;
                }
            }
        }

        if (relinkedCount > 0) {
            {
                std::lock_guard<std::mutex> lock(m_savedMutex);
                for (size_t i = 0; i < snap.size() && i < m_saved.size(); ++i) {
                    m_saved[i].address = snap[i].address;
                }
            }
            m_lastSavedRefreshTime = -1.0;
            if (m_onSave) m_onSave();
        }

        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            if (relinkedCount > 0) {
                m_savedStatusText = "Relink OK: " + std::to_string(relinkedCount) + "/" + std::to_string(snap.size());
            } else {
                m_savedStatusText = "Khong tim thay khop chinh xac (giu nguyen dia chi cu)";
            }
        }
        m_isScanning.store(false);
    });
}

void MemoryScanner::PointerSearch(uintptr_t targetAddr, uintptr_t maxOffset) {
    if (m_isScanning.load() || targetAddr == 0) return;

    std::vector<MemoryRegion> targetRegions;
    {
        std::lock_guard<std::mutex> rlock(m_regionsMutex);
        for (const auto& r : m_regions) {
            if (r.selected) targetRegions.push_back(r);
        }
    }
    if (targetRegions.empty()) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_ptrStatusText = "Chua chon vung nho nao!";
        return;
    }

    JoinWorkerIfNeeded();
    m_isScanning.store(true);
    m_scanProgress.store(0.0f);
    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_ptrStatusText = "Dang quet Pointer (GG Mode)...";
    }

    targetAddr = UntagPtr(targetAddr);
    m_workerThread = std::thread([this, targetRegions = std::move(targetRegions), targetAddr, maxOffset]() {
        ModuleMapInfo mcpe = GetMcpeMapInfo();
        if (mcpe.base == 0) mcpe.base = GetMcpeBaseAddress();
        const pid_t selfPid = getpid();

        std::vector<PointerHit> hits;
        hits.reserve(256);
        std::vector<uint8_t> buf(kScanBlockSize);
        constexpr size_t kMaxPtrHits = 2000;

        for (size_t rIdx = 0; rIdx < targetRegions.size(); ++rIdx) {
            if (hits.size() >= kMaxPtrHits) break;
            const auto& reg = targetRegions[rIdx];
            for (uintptr_t addr = reg.start; addr < reg.end; addr += kScanBlockSize) {
                if (hits.size() >= kMaxPtrHits) break;
                size_t toRead = std::min(kScanBlockSize, static_cast<size_t>(reg.end - addr));
                if (toRead < 8) break;

                struct iovec local{ buf.data(), toRead };
                struct iovec remote{ reinterpret_cast<void*>(addr), toRead };
                ssize_t n = process_vm_readv(selfPid, &local, 1, &remote, 1, 0);
                if (n < 8) continue;

                for (size_t off = 0; off + 8 <= static_cast<size_t>(n); off += 8) {
                    uint64_t valRaw = 0;
                    std::memcpy(&valRaw, buf.data() + off, 8);
                    uintptr_t val = UntagPtr(valRaw);
                    if (val < 0x100000ULL) continue;
                    if (val <= targetAddr && (targetAddr - val) <= maxOffset) {
                        PointerHit h;
                        h.ptrAddr = addr + off;
                        h.pointedVal = val;
                        h.offset = static_cast<uintptr_t>(targetAddr - val);
                        if (mcpe.base != 0 && InRanges(h.ptrAddr, mcpe.rwRanges)) {
                            h.isStaticMcpe = true;
                            h.mcpeBaseOffset = h.ptrAddr - mcpe.base;
                        }
                        hits.push_back(h);
                        if (hits.size() >= kMaxPtrHits) break;
                    }
                }
            }
            m_scanProgress.store(static_cast<float>(rIdx + 1) / static_cast<float>(targetRegions.size()));
            std::this_thread::yield();
        }

        // Sap xep Static libminecraftpe.so len dau, sau do theo offset nho nhat
        std::sort(hits.begin(), hits.end(), [](const PointerHit& a, const PointerHit& b) {
            if (a.isStaticMcpe != b.isStaticMcpe) return a.isStaticMcpe > b.isStaticMcpe;
            return a.offset < b.offset;
        });

        size_t total = hits.size();
        {
            std::lock_guard<std::mutex> lock(m_ptrMutex);
            m_ptrHits = std::move(hits);
        }
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            m_ptrStatusText = "Tim thay " + std::to_string(total) + " con tro" +
                              (total >= kMaxPtrHits ? " (gioi han 2000)" : "");
        }
        m_isScanning.store(false);
    });
}

void MemoryScanner::AutoPointerScan(uintptr_t targetAddr, uintptr_t maxOffset, int maxDepth) {
    if (m_isScanning.load() || targetAddr == 0) return;
    targetAddr = UntagPtr(targetAddr);
    maxDepth = std::clamp(maxDepth, 1, 5);

    std::vector<MemoryRegion> targetRegions;
    {
        std::lock_guard<std::mutex> rlock(m_regionsMutex);
        for (const auto& r : m_regions) {
            if (r.selected) targetRegions.push_back(r);
        }
    }
    if (targetRegions.empty()) {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_ptrStatusText = "Chua chon vung nho nao!";
        return;
    }

    JoinWorkerIfNeeded();
    m_isScanning.store(true);
    m_scanProgress.store(0.0f);
    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_ptrStatusText = "Dang quet Pointer Scan da cap...";
    }

    m_workerThread = std::thread([this, targetRegions = std::move(targetRegions), targetAddr, maxOffset, maxDepth]() {
        ModuleMapInfo mcpe = GetMcpeMapInfo();
        if (mcpe.base == 0) mcpe.base = GetMcpeBaseAddress();
        const pid_t selfPid = getpid();

        std::vector<PointerChainResult> chains;
        if (mcpe.base == 0) {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            m_ptrStatusText = "Khong tim thay base libminecraftpe.so!";
            m_isScanning.store(false);
            return;
        }

        // Dam bao cac vung rw-p cua libminecraftpe.so luon duoc quet de tim Static Root
        std::vector<MemoryRegion> scanRegions = targetRegions;
        for (const auto& rw : mcpe.rwRanges) {
            bool covered = false;
            for (const auto& sr : scanRegions) {
                if (sr.start <= rw.first && sr.end >= rw.second) {
                    covered = true;
                    break;
                }
            }
            if (!covered) {
                MemoryRegion mr;
                mr.start = rw.first;
                mr.end = rw.second;
                mr.permissions = "rw-p";
                mr.name = "libminecraftpe.so";
                mr.category = GGRegionCat::Cd;
                mr.selected = true;
                scanRegions.push_back(std::move(mr));
            }
        }

        // nodeAddr -> { childAddr, offsetFromPointedToChild }
        struct Edge { uintptr_t child; uintptr_t offset; };
        std::unordered_map<uintptr_t, Edge> parentMap;
        std::vector<uintptr_t> frontier = { targetAddr };
        std::vector<uint8_t> buf(kScanBlockSize);
        constexpr size_t kMaxFrontierPerLevel = 6000;
        constexpr size_t kMaxChainsCap = 400;

        for (int depth = 1; depth <= maxDepth && !frontier.empty() && chains.size() < kMaxChainsCap; ++depth) {
            {
                std::lock_guard<std::mutex> slock(m_statusMutex);
                m_ptrStatusText = "Dang quet Depth " + std::to_string(depth) + "/" + std::to_string(maxDepth) +
                                  " (Frontier: " + std::to_string(frontier.size()) + ")...";
            }
            std::vector<uintptr_t> nextFrontier;
            nextFrontier.reserve(1024);

            for (size_t rIdx = 0; rIdx < scanRegions.size(); ++rIdx) {
                if (chains.size() >= kMaxChainsCap) break;
                const auto& reg = scanRegions[rIdx];

                for (uintptr_t addr = reg.start; addr < reg.end; addr += kScanBlockSize) {
                    size_t toRead = std::min(kScanBlockSize, static_cast<size_t>(reg.end - addr));
                    if (toRead < 8) break;

                    struct iovec local{ buf.data(), toRead };
                    struct iovec remote{ reinterpret_cast<void*>(addr), toRead };
                    ssize_t n = process_vm_readv(selfPid, &local, 1, &remote, 1, 0);
                    if (n < 8) continue;

                    for (size_t off = 0; off + 8 <= static_cast<size_t>(n); off += 8) {
                        uint64_t valRaw = 0;
                        std::memcpy(&valRaw, buf.data() + off, 8);
                        uintptr_t v = UntagPtr(valRaw);
                        if (v < 0x100000ULL) continue;

                        // Tim phan tu nho nhat >= v trong frontier (da sort tang dan)
                        auto it = std::lower_bound(frontier.begin(), frontier.end(), v);
                        if (it == frontier.end()) continue;
                        uintptr_t child = *it;
                        if (child - v > maxOffset) continue;

                        uintptr_t ptrAddr = addr + off;
                        uintptr_t stepOff = child - v;

                        if (InRanges(ptrAddr, mcpe.rwRanges)) {
                            // Da cham Static Base trong libminecraftpe.so! Truy nguoc tao Pointer Path
                            std::vector<uintptr_t> offs;
                            offs.push_back(ptrAddr - mcpe.base);
                            offs.push_back(stepOff);

                            uintptr_t curChild = child;
                            int safety = 0;
                            while (curChild != targetAddr && safety++ < 8) {
                                auto pIt = parentMap.find(curChild);
                                if (pIt == parentMap.end()) break;
                                offs.push_back(pIt->second.offset);
                                curChild = pIt->second.child;
                            }

                            if (curChild == targetAddr) {
                                PointerChainResult res;
                                res.offsets = std::move(offs);
                                char tmp[32]{};
                                std::snprintf(tmp, sizeof(tmp), "base+0x%llX", static_cast<unsigned long long>(res.offsets[0]));
                                res.pathStr = tmp;
                                for (size_t k = 1; k < res.offsets.size(); ++k) {
                                    std::snprintf(tmp, sizeof(tmp), ", 0x%llX", static_cast<unsigned long long>(res.offsets[k]));
                                    res.pathStr += tmp;
                                }
                                chains.push_back(std::move(res));
                                if (chains.size() >= kMaxChainsCap) break;
                            }
                        } else if (depth < maxDepth && nextFrontier.size() < kMaxFrontierPerLevel) {
                            if (parentMap.find(ptrAddr) == parentMap.end()) {
                                parentMap[ptrAddr] = { child, stepOff };
                                nextFrontier.push_back(ptrAddr);
                            }
                        }
                    }
                }
                float levelBase = static_cast<float>(depth - 1) / static_cast<float>(maxDepth);
                float levelPart = (static_cast<float>(rIdx + 1) / static_cast<float>(scanRegions.size())) / static_cast<float>(maxDepth);
                m_scanProgress.store(levelBase + levelPart);
                std::this_thread::yield();
            }

            std::sort(nextFrontier.begin(), nextFrontier.end());
            nextFrontier.erase(std::unique(nextFrontier.begin(), nextFrontier.end()), nextFrontier.end());
            frontier = std::move(nextFrontier);
        }

        // Uu tien chuoi ngan nhat (it cap con tro nhat)
        std::sort(chains.begin(), chains.end(), [](const PointerChainResult& a, const PointerChainResult& b) {
            return a.offsets.size() < b.offsets.size();
        });

        size_t total = chains.size();
        {
            std::lock_guard<std::mutex> lock(m_ptrMutex);
            m_ptrChains = std::move(chains);
        }
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            m_ptrStatusText = "Pointer Scan xong: " + std::to_string(total) + " Static Paths";
        }
        m_isScanning.store(false);
    });
}

void MemoryScanner::TickFreeze() {
    auto now = std::chrono::steady_clock::now();
    if (m_lastFreezeTick.time_since_epoch().count() != 0 &&
        std::chrono::duration_cast<std::chrono::milliseconds>(now - m_lastFreezeTick).count() < 33) {
        return;
    }
    m_lastFreezeTick = now;

    std::lock_guard<std::mutex> lock(m_savedMutex);
    for (const auto& item : m_saved) {
        if (item.frozen) {
            SafeWrite(item.address, &item.freezeRaw, GetTypeSize(item.type));
        }
    }
}

void MemoryScanner::DrawNumpad(float s) {
    if (m_numpadTarget < 1 || m_numpadTarget > 4) return;
    char* targetBuf = m_valBuf;
    size_t targetCap = sizeof(m_valBuf);
    const char* fieldName = "Gia tri";
    if (m_numpadTarget == 2) { targetBuf = m_maxBuf; targetCap = sizeof(m_maxBuf); fieldName = "Max"; }
    else if (m_numpadTarget == 3 || m_numpadTarget == 4) { targetBuf = m_writeBuf; targetCap = sizeof(m_writeBuf); fieldName = "Sua"; }

    float keyH = 30.0f * s;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    ImGui::PushStyleColor(ImGuiCol_Border, accent);
    ImGui::BeginChild("##NumpadInline", ImVec2(-1.0f, keyH * 4.0f + 74.0f * s), true);
    ImGui::TextColored(accent, "> %s: %s", fieldName, targetBuf);

    float avail = ImGui::GetContentRegionAvail().x;
    float sp = ImGui::GetStyle().ItemSpacing.x;
    float keyW = std::clamp((avail - sp * 3.0f) / 4.0f, 42.0f * s, 110.0f * s);
    const char* keys[] = { "7","8","9","<", "4","5","6","C", "1","2","3","-", "0",".","OK","" };
    for (int r = 0; r < 4; ++r) {
        for (int c = 0; c < 4; ++c) {
            const char* k = keys[r * 4 + c];
            if (k[0] == '\0') continue;
            if (c > 0) ImGui::SameLine();
            ImGui::PushID(r * 10 + c);
            if (ImGui::Button(k, ImVec2(keyW, keyH))) {
                ImGui::ClearActiveID();
                size_t len = std::strlen(targetBuf);
                if (std::strcmp(k, "OK") == 0) m_numpadTarget = 0;
                else if (std::strcmp(k, "C") == 0) targetBuf[0] = '\0';
                else if (std::strcmp(k, "<") == 0) { if (len > 0) targetBuf[len - 1] = '\0'; }
                else if (len + 1 < targetCap) std::strcat(targetBuf, k);
            }
            ImGui::PopID();
        }
    }
    ImGui::EndChild();
    ImGui::PopStyleColor();
}

void MemoryScanner::DrawHexNumpad(float s) {
    if (m_numpadTarget < 5 || m_numpadTarget > 8) return;
    char* targetBuf = m_ptrPathBuf;
    size_t targetCap = sizeof(m_ptrPathBuf);
    const char* fieldName = "Ptr Path";
    if (m_numpadTarget == 6) { targetBuf = m_ptrTargetBuf; targetCap = sizeof(m_ptrTargetBuf); fieldName = "Target"; }
    else if (m_numpadTarget == 7) { targetBuf = m_ptrMaxOffBuf; targetCap = sizeof(m_ptrMaxOffBuf); fieldName = "MaxOff"; }
    else if (m_numpadTarget == 8) { targetBuf = m_gotoBuf; targetCap = sizeof(m_gotoBuf); fieldName = "Hex Addr"; }

    float keyH = 30.0f * s;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    ImGui::PushStyleColor(ImGuiCol_Border, accent);
    ImGui::BeginChild("##HexNumpad", ImVec2(-1.0f, keyH * 4.0f + 74.0f * s), true);
    ImGui::TextColored(accent, "> %s: %s", fieldName, targetBuf);

    float avail = ImGui::GetContentRegionAvail().x;
    float sp = ImGui::GetStyle().ItemSpacing.x;
    float keyW = std::clamp((avail - sp * 5.0f) / 6.35f, 34.0f * s, 80.0f * s);
    const char* keys[4][6] = {
        { "7", "8", "9", "A", "B", "<" },
        { "4", "5", "6", "C", "D", "Clr" },
        { "1", "2", "3", "E", "F", "base+" },
        { "0", "x", ",", "0x", "OK", "" }
    };
    for (int r = 0; r < 4; ++r) {
        for (int c = 0; c < 6; ++c) {
            const char* k = keys[r][c];
            if (k[0] == '\0') continue;
            if (c > 0) ImGui::SameLine();
            float bw = (std::strcmp(k, "base+") == 0) ? (keyW * 1.35f) : keyW;
            ImGui::PushID(r * 10 + c);
            if (ImGui::Button(k, ImVec2(bw, keyH))) {
                ImGui::ClearActiveID();
                size_t len = std::strlen(targetBuf);
                if (std::strcmp(k, "OK") == 0) {
                    m_numpadTarget = 0;
                } else if (std::strcmp(k, "Clr") == 0) {
                    targetBuf[0] = '\0';
                } else if (std::strcmp(k, "<") == 0) {
                    if (len > 0) targetBuf[len - 1] = '\0';
                } else if (std::strcmp(k, "base+") == 0) {
                    const char* ins = "base+0x";
                    if (len + std::strlen(ins) < targetCap) std::strcat(targetBuf, ins);
                } else {
                    if (len + std::strlen(k) < targetCap) std::strcat(targetBuf, k);
                }
            }
            ImGui::PopID();
        }
    }
    ImGui::EndChild();
    ImGui::PopStyleColor();
}

void MemoryScanner::DrawTabContent(int tabIdx, LuaEngine* luaEngine, int& activeTabOut) {
    if (!m_regionsInitialized) {
        RefreshRegions("libminecraftpe.so");
    }
    if (!m_autoRelinkAttempted && m_regionsInitialized) {
        m_autoRelinkAttempted = true;
        RelinkSavedAsync(false);
    }

    bool en = MenuUI::IsEnglish();
    float s = ImGui::GetFontSize() / 24.0f;
    bool scanning = m_isScanning.load();
    ScanType currType = static_cast<ScanType>(m_scanTypeIdx);
    ScanCondition currCond = static_cast<ScanCondition>(m_condIdx);
    size_t typeSize = GetTypeSize(currType);
    float availW = ImGui::GetContentRegionAvail().x;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    const ImGuiStyle& st = ImGui::GetStyle();

    // ---------------------------------------------------------
    // TAB 0: SCAN (GameGuardian Style + Side Numpad + Del Row)
    // ---------------------------------------------------------
    if (tabIdx == 0) {
        bool showPad = (m_numpadTarget >= 1 && m_numpadTarget <= 3);
        float leftW = availW;

        float comboW = std::min(165.0f * s, leftW * 0.44f);
        ImGui::SetNextItemWidth(comboW);
        ImGui::Combo("##Type", &m_scanTypeIdx, kTypeNames, IM_ARRAYSIZE(kTypeNames));
        ImGui::SameLine();
        ImGui::SetNextItemWidth(comboW);
        ImGui::Combo("##Cond", &m_condIdx, en ? kCondNamesEn : kCondNamesVi, 9);

        bool needsVal = (currCond <= ScanCondition::Range);
        if (needsVal) {
            ImGui::SetNextItemWidth(std::min(140.0f * s, leftW * 0.45f));
            ImGui::InputText("##ValInput", m_valBuf, sizeof(m_valBuf));
            ImGui::SameLine();
            if (ImGui::Button("123##Num1")) m_numpadTarget = (m_numpadTarget == 1 ? 0 : 1);

            if (currCond == ScanCondition::Range) {
                ImGui::SameLine();
                ImGui::SetNextItemWidth(std::min(110.0f * s, leftW * 0.35f));
                ImGui::InputText("##MaxInput", m_maxBuf, sizeof(m_maxBuf));
                ImGui::SameLine();
                if (ImGui::Button("123##Num2")) m_numpadTarget = (m_numpadTarget == 2 ? 0 : 2);
            }
        }

        if (scanning) ImGui::BeginDisabled();
        if (ImGui::Button("> First Scan")) FirstScan(m_valBuf, m_maxBuf, currType, currCond);
        ImGui::SameLine();
        if (ImGui::Button("+ Next Scan")) NextScan(m_valBuf, m_maxBuf, currType, currCond);
        ImGui::SameLine();
        if (ImGui::Button("? Unknown")) FirstScan("0", "0", currType, ScanCondition::Changed);
        ImGui::SameLine();
        if (ImGui::Button("X Clear")) ClearResults();
        if (scanning) ImGui::EndDisabled();

        std::string statusCopy;
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            statusCopy = m_statusText;
        }
        ImGui::TextColored(accent, "> %s", statusCopy.c_str());
        if (scanning) {
            ImGui::SameLine();
            ImGui::ProgressBar(m_scanProgress.load(), ImVec2(leftW * 0.4f, 0.0f));
        }

        ImGui::Text(en ? "Edit:" : "Sua:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(120.0f * s);
        ImGui::InputText("##WriteInput", m_writeBuf, sizeof(m_writeBuf));
        ImGui::SameLine();
        if (ImGui::Button("123##Num3")) m_numpadTarget = (m_numpadTarget == 3 ? 0 : 3);
        ImGui::SameLine();
        if (scanning) ImGui::BeginDisabled();
        if (ImGui::Button("Edit All")) WriteAllResults(m_writeBuf, currType);
        if (scanning) ImGui::EndDisabled();

        if (showPad) {
            DrawNumpad(s);
        }

        std::vector<ScanEntry> snapshot;
        {
            std::lock_guard<std::mutex> rlock(m_resultsMutex);
            size_t cap = std::min(m_results.size(), kMaxDisplayRows);
            snapshot.assign(m_results.begin(), m_results.begin() + cap);
            ImGui::TextDisabled(en ? "Results: %zu (showing %zu)" : "Ket qua: %zu (hien %zu)", m_results.size(), cap);
        }

        double now = ImGui::GetTime();
        if (m_lastRefreshTime < 0.0 || now - m_lastRefreshTime >= 0.25 || m_cachedDisplayValues.size() != snapshot.size()) {
            m_lastRefreshTime = now;
            m_cachedDisplayValues.resize(snapshot.size());
            for (size_t i = 0; i < snapshot.size(); ++i) {
                uint64_t raw = 0;
                bool ok = SafeRead(snapshot[i].address, &raw, typeSize);
                m_cachedDisplayValues[i] = {ok, raw};
            }
        }

        float addrColW = ImGui::CalcTextSize("0x7FFFFFFFFFFF").x + st.CellPadding.x * 2.0f + 8.0f * s;
        float valColW = ImGui::CalcTextSize("-99999.99 [Khoa]").x + st.CellPadding.x * 2.0f + 8.0f * s;
        const char* actBtns[] = { "W", "Cp", "Ptr", "Tst", "Sav", "Go", "X" };
        float actColW = st.CellPadding.x * 2.0f + st.ItemSpacing.x * 6.0f + 14.0f * s;
        for (const char* b : actBtns) {
            actColW += ImGui::CalcTextSize(b).x + st.FramePadding.x * 2.0f;
        }

        if (ImGui::BeginTable("##Results", 3,
                              ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_ScrollX | ImGuiTableFlags_SizingFixedFit,
                              ImVec2(0, 0))) {
            ImGui::TableSetupColumn(en ? "Address" : "Dia chi", ImGuiTableColumnFlags_WidthFixed, addrColW);
            ImGui::TableSetupColumn(en ? "Value" : "Gia tri", ImGuiTableColumnFlags_WidthFixed, valColW);
            ImGui::TableSetupColumn(en ? "Actions" : "Thao tac", ImGuiTableColumnFlags_WidthFixed, actColW);
            ImGui::TableHeadersRow();
            MenuUI::ApplyTouchScroll();

            int removeScanIdx = -1;
            uintptr_t removeScanAddr = 0;

            for (size_t i = 0; i < snapshot.size(); ++i) {
                uintptr_t addr = snapshot[i].address;
                auto [ok, raw] = m_cachedDisplayValues[i];
                int tStat = snapshot[i].writeTestStatus;

                ImGui::TableNextRow();
                ImGui::PushID(static_cast<int>(i + 10000));

                ImGui::TableSetColumnIndex(0);
                ImGui::Text("0x%llX", static_cast<unsigned long long>(addr));

                ImGui::TableSetColumnIndex(1);
                if (ok) {
                    if (tStat == 1) ImGui::TextColored(ImVec4(0.35f, 0.95f, 0.55f, 1.0f), "%s [OK]", FormatRawValue(raw, currType).c_str());
                    else if (tStat == -1) ImGui::TextColored(ImVec4(0.95f, 0.45f, 0.45f, 1.0f), "%s [Khoa]", FormatRawValue(raw, currType).c_str());
                    else ImGui::TextUnformatted(FormatRawValue(raw, currType).c_str());
                } else {
                    ImGui::TextDisabled("N/A");
                }

                ImGui::TableSetColumnIndex(2);
                if (ImGui::Button("W")) {
                    uint64_t wRaw = 0;
                    if (ParseRawValue(m_writeBuf, currType, wRaw)) {
                        SafeWrite(addr, &wRaw, typeSize);
                        m_lastRefreshTime = -1.0;
                    }
                }
                ImGui::SameLine();
                if (ImGui::Button("Cp")) {
                    CopyAddress(addr);
                }
                ImGui::SameLine();
                if (ImGui::Button("Ptr")) {
                    std::snprintf(m_ptrTargetBuf, sizeof(m_ptrTargetBuf), "0x%llX", static_cast<unsigned long long>(addr));
                    m_drillOffsets.clear();
                    m_drillLeafAddr = addr;
                    activeTabOut = 2;
                }
                ImGui::SameLine();
                if (ImGui::Button("Tst")) {
                    TestWriteCandidate(i, currType);
                }
                ImGui::SameLine();
                if (ImGui::Button("Sav")) {
                    uint64_t sRaw = raw;
                    ParseRawValue(m_writeBuf, currType, sRaw);
                    SavedEntry newEntry;
                    newEntry.address = addr;
                    newEntry.type = currType;
                    newEntry.freezeRaw = ok ? raw : sRaw;
                    newEntry.frozen = false;
                    CaptureAnchor(newEntry);
                    {
                        std::lock_guard<std::mutex> slock(m_savedMutex);
                        m_saved.push_back(std::move(newEntry));
                    }
                    m_lastSavedRefreshTime = -1.0;
                    if (m_onSave) m_onSave();
                }
                ImGui::SameLine();
                if (ImGui::Button("Go")) {
                    m_viewerBase = (addr >= 0x20) ? (addr - 0x20) : addr;
                    activeTabOut = 4;
                }
                ImGui::SameLine();
                ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.65f, 0.20f, 0.24f, 0.85f));
                if (ImGui::Button("X")) {
                    removeScanIdx = static_cast<int>(i);
                    removeScanAddr = addr;
                }
                ImGui::PopStyleColor();

                ImGui::PopID();
            }
            ImGui::EndTable();

            if (removeScanIdx >= 0 && !scanning) {
                std::lock_guard<std::mutex> rlock(m_resultsMutex);
                if (static_cast<size_t>(removeScanIdx) < m_results.size() &&
                    m_results[removeScanIdx].address == removeScanAddr) {
                    m_results.erase(m_results.begin() + removeScanIdx);
                    m_lastRefreshTime = -1.0;
                }
            }
        }
    }
    // ---------------------------------------------------------
    // TAB 1: SAVED & FREEZE (Live Read + 123 Numpad)
    // ---------------------------------------------------------
    else if (tabIdx == 1) {
        if (ImGui::Button(en ? "X Clear" : "X Xoa")) {
            {
                std::lock_guard<std::mutex> lock(m_savedMutex);
                m_saved.clear();
            }
            m_lastSavedRefreshTime = -1.0;
            if (m_onSave) m_onSave();
        }
        ImGui::SameLine();
        if (scanning) ImGui::BeginDisabled();
        if (ImGui::Button(en ? "Relink" : "Tim lai")) {
            RelinkSavedAsync(true);
        }
        if (scanning) ImGui::EndDisabled();
        ImGui::SameLine();
        ImGui::Text(en ? "Val:" : "Gia tri:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(115.0f * s, availW * 0.25f));
        ImGui::InputText("##FreezeVal", m_writeBuf, sizeof(m_writeBuf));
        ImGui::SameLine();
        if (ImGui::Button("123##Num4")) m_numpadTarget = (m_numpadTarget == 4 ? 0 : 4);

        ImGui::Text("Ptr Path:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(230.0f * s, availW * 0.44f));
        ImGui::InputText("##PtrPathInput", m_ptrPathBuf, sizeof(m_ptrPathBuf));
        ImGui::SameLine();
        if (ImGui::Button("123/Hex##Num5")) m_numpadTarget = (m_numpadTarget == 5 ? 0 : 5);
        ImGui::SameLine();
        if (ImGui::Button("Set All Path")) {
            std::vector<uintptr_t> offs;
            if (ParsePointerPath(m_ptrPathBuf, offs)) {
                uintptr_t base = GetMcpeBaseAddress();
                uintptr_t resolved = ReadPointerPath(base, offs);
                {
                    std::lock_guard<std::mutex> lock(m_savedMutex);
                    if (m_saved.empty() && resolved != 0) {
                        SavedEntry e;
                        e.address = resolved;
                        e.type = ScanType::Float;
                        e.pointerPath = m_ptrPathBuf;
                        m_saved.push_back(std::move(e));
                    } else {
                        for (auto& it : m_saved) {
                            it.pointerPath = m_ptrPathBuf;
                            if (resolved != 0) it.address = resolved;
                        }
                    }
                }
                m_lastSavedRefreshTime = -1.0;
                if (m_onSave) m_onSave();
                std::lock_guard<std::mutex> slock(m_statusMutex);
                m_savedStatusText = (resolved != 0) ? "Da gan & Relink Pointer Path OK!" : "Da luu Path (chua doc duoc dia chi)";
            } else {
                std::lock_guard<std::mutex> slock(m_statusMutex);
                m_savedStatusText = "Loi cu phap Pointer Path!";
            }
        }
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            if (!m_savedStatusText.empty()) {
                ImGui::TextColored(accent, "> %s", m_savedStatusText.c_str());
            }
        }

        if (m_numpadTarget == 4) {
            DrawNumpad(s);
        } else if (m_numpadTarget == 5) {
            DrawHexNumpad(s);
        }

        // Snapshot (addr, type) de doc gia tri truc tiep tu RAM moi 0.25s
        std::vector<std::pair<uintptr_t, ScanType>> savedSnapshot;
        {
            std::lock_guard<std::mutex> lock(m_savedMutex);
            savedSnapshot.reserve(m_saved.size());
            for (const auto& item : m_saved) {
                savedSnapshot.emplace_back(item.address, item.type);
            }
        }

        double now = ImGui::GetTime();
        if (m_lastSavedRefreshTime < 0.0 || now - m_lastSavedRefreshTime >= 0.25 ||
            m_savedCachedValues.size() != savedSnapshot.size()) {
            m_lastSavedRefreshTime = now;
            m_savedCachedValues.resize(savedSnapshot.size());
            for (size_t i = 0; i < savedSnapshot.size(); ++i) {
                uint64_t liveRaw = 0;
                bool ok = SafeRead(savedSnapshot[i].first, &liveRaw, GetTypeSize(savedSnapshot[i].second));
                m_savedCachedValues[i] = {ok, liveRaw};
            }
        }

        float frzColW = ImGui::CalcTextSize("FREEZE: OFF").x + st.FramePadding.x * 2.0f + st.CellPadding.x * 2.0f + 6.0f * s;
        float addrColW = ImGui::CalcTextSize("0x7FFFFFFFFFFF [PP]").x + st.CellPadding.x * 2.0f + 8.0f * s;
        float valColW = ImGui::CalcTextSize("[F] -99999.99").x + st.CellPadding.x * 2.0f + 8.0f * s;
        const char* savBtns[] = { "Cp", "Ptr", "Set", "Path", "+1", "-1", "X" };
        float actColW = st.CellPadding.x * 2.0f + st.ItemSpacing.x * 6.0f + 14.0f * s;
        for (const char* b : savBtns) {
            actColW += ImGui::CalcTextSize(b).x + st.FramePadding.x * 2.0f;
        }

        if (ImGui::BeginTable("##SavedTable", 4,
                              ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_ScrollX | ImGuiTableFlags_SizingFixedFit,
                              ImVec2(0, 0))) {
            ImGui::TableSetupColumn("Freeze", ImGuiTableColumnFlags_WidthFixed, frzColW);
            ImGui::TableSetupColumn(en ? "Address" : "Dia chi", ImGuiTableColumnFlags_WidthFixed, addrColW);
            ImGui::TableSetupColumn(en ? "Live Value" : "Gia tri", ImGuiTableColumnFlags_WidthFixed, valColW);
            ImGui::TableSetupColumn(en ? "Actions" : "Thao tac", ImGuiTableColumnFlags_WidthFixed, actColW);
            ImGui::TableHeadersRow();
            MenuUI::ApplyTouchScroll();

            bool changed = false;
            {
                std::lock_guard<std::mutex> lock(m_savedMutex);
                int removeIdx = -1;
                for (size_t i = 0; i < m_saved.size(); ++i) {
                    auto& item = m_saved[i];
                    bool liveOk = (i < m_savedCachedValues.size()) ? m_savedCachedValues[i].first : false;
                    uint64_t liveRaw = (i < m_savedCachedValues.size()) ? m_savedCachedValues[i].second : item.freezeRaw;

                    ImGui::TableNextRow();
                    ImGui::PushID(static_cast<int>(i + 50000));

                    ImGui::TableSetColumnIndex(0);
                    const bool wasFrozen = item.frozen;
                    if (wasFrozen) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.16f, 0.65f, 0.40f, 1.0f));
                    if (ImGui::Button(wasFrozen ? "FREEZE: ON" : "FREEZE: OFF")) {
                        item.frozen = !item.frozen;
                        if (item.frozen && liveOk) {
                            item.freezeRaw = liveRaw;
                        }
                        changed = true;
                    }
                    if (wasFrozen) ImGui::PopStyleColor();

                    ImGui::TableSetColumnIndex(1);
                    const char* tag = "";
                    if (!item.pointerPath.empty()) tag = "[PP]";
                    else if (item.anchorKind == 1) tag = "[M]";
                    else if (item.anchorKind == 2) tag = "[V]";
                    else if (item.anchorKind == 3) tag = "[P]";
                    else if (item.anchorKind == 4) tag = "[S]";
                    ImGui::Text("0x%llX %s", static_cast<unsigned long long>(item.address), tag);

                    ImGui::TableSetColumnIndex(2);
                    if (item.frozen) {
                        ImGui::TextColored(accent, "[F] %s", FormatRawValue(item.freezeRaw, item.type).c_str());
                    } else if (liveOk) {
                        ImGui::TextUnformatted(FormatRawValue(liveRaw, item.type).c_str());
                    } else {
                        ImGui::TextDisabled("N/A");
                    }

                    ImGui::TableSetColumnIndex(3);
                    if (ImGui::Button("Cp")) CopyAddress(item.address);
                    ImGui::SameLine();
                    if (ImGui::Button("Ptr")) {
                        std::snprintf(m_ptrTargetBuf, sizeof(m_ptrTargetBuf), "0x%llX", static_cast<unsigned long long>(item.address));
                        m_drillOffsets.clear();
                        m_drillLeafAddr = item.address;
                        activeTabOut = 2;
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Set")) {
                        uint64_t newRaw = 0;
                        if (ParseRawValue(m_writeBuf, item.type, newRaw)) {
                            item.freezeRaw = newRaw;
                            SafeWrite(item.address, &newRaw, GetTypeSize(item.type));
                            m_lastSavedRefreshTime = -1.0;
                            changed = true;
                        }
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Path")) {
                        item.pointerPath = m_ptrPathBuf;
                        std::vector<uintptr_t> offs;
                        if (ParsePointerPath(item.pointerPath, offs)) {
                            uintptr_t resolved = ReadPointerPath(GetMcpeBaseAddress(), offs);
                            if (resolved != 0) item.address = resolved;
                        }
                        m_lastSavedRefreshTime = -1.0;
                        changed = true;
                    }
                    ImGui::SameLine();
                    auto stepValue = [&](int delta) {
                        uint64_t baseRaw = (!item.frozen && liveOk) ? liveRaw : item.freezeRaw;
                        if (item.type == ScanType::Float) {
                            float f = 0.0f;
                            std::memcpy(&f, &baseRaw, 4);
                            f += static_cast<float>(delta);
                            std::memcpy(&item.freezeRaw, &f, 4);
                        } else if (item.type == ScanType::Double) {
                            double d = 0.0;
                            std::memcpy(&d, &baseRaw, 8);
                            d += static_cast<double>(delta);
                            std::memcpy(&item.freezeRaw, &d, 8);
                        } else if (item.type == ScanType::Dword) {
                            int32_t v = 0;
                            std::memcpy(&v, &baseRaw, 4);
                            v += delta;
                            std::memcpy(&item.freezeRaw, &v, 4);
                        } else if (item.type == ScanType::Qword) {
                            int64_t v = 0;
                            std::memcpy(&v, &baseRaw, 8);
                            v += delta;
                            std::memcpy(&item.freezeRaw, &v, 8);
                        } else {
                            item.freezeRaw = static_cast<uint64_t>(static_cast<int64_t>(baseRaw) + delta);
                        }
                        SafeWrite(item.address, &item.freezeRaw, GetTypeSize(item.type));
                        m_lastSavedRefreshTime = -1.0;
                        changed = true;
                    };
                    if (ImGui::Button("+1")) stepValue(1);
                    ImGui::SameLine();
                    if (ImGui::Button("-1")) stepValue(-1);
                    ImGui::SameLine();
                    ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.65f, 0.20f, 0.24f, 0.85f));
                    if (ImGui::Button("X")) {
                        removeIdx = static_cast<int>(i);
                        changed = true;
                    }
                    ImGui::PopStyleColor();

                    ImGui::PopID();
                }
                if (removeIdx >= 0) {
                    m_saved.erase(m_saved.begin() + removeIdx);
                    m_lastSavedRefreshTime = -1.0;
                }
            }
            if (changed && m_onSave) m_onSave();
            ImGui::EndTable();
        }
    }
    // ---------------------------------------------------------
    // TAB 2: REGIONS (Full GameGuardian Categories + All + Search + Sort)
    // ---------------------------------------------------------
    // ---------------------------------------------------------
    // TAB 2: POINTER SEARCH & AUTO POINTER SCAN (GameGuardian Style)
    // ---------------------------------------------------------
    else if (tabIdx == 2) {
        const bool mode0 = (m_ptrSubMode == 0);
        if (mode0) ImGui::PushStyleColor(ImGuiCol_Button, accent);
        if (ImGui::Button("GG Pointer Search")) m_ptrSubMode = 0;
        if (mode0) ImGui::PopStyleColor();
        ImGui::SameLine();
        const bool mode1 = (m_ptrSubMode == 1);
        if (mode1) ImGui::PushStyleColor(ImGuiCol_Button, accent);
        if (ImGui::Button("Auto Pointer Scan")) m_ptrSubMode = 1;
        if (mode1) ImGui::PopStyleColor();

        ImGui::Text("Target:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(155.0f * s, availW * 0.30f));
        ImGui::InputText("##PtrTarget", m_ptrTargetBuf, sizeof(m_ptrTargetBuf), ImGuiInputTextFlags_CharsHexadecimal);
        ImGui::SameLine();
        if (ImGui::Button("123/Hex##Num6")) m_numpadTarget = (m_numpadTarget == 6 ? 0 : 6);
        ImGui::SameLine();
        if (ImGui::Button("Paste") && !m_copiedAddr.empty()) {
            std::snprintf(m_ptrTargetBuf, sizeof(m_ptrTargetBuf), "%s", m_copiedAddr.c_str());
            m_drillOffsets.clear();
            m_drillLeafAddr = static_cast<uintptr_t>(std::strtoull(m_ptrTargetBuf, nullptr, 16));
        }

        ImGui::Text("MaxOff: 0x"); ImGui::SameLine();
        ImGui::SetNextItemWidth(76.0f * s);
        ImGui::InputText("##PtrMaxOff", m_ptrMaxOffBuf, sizeof(m_ptrMaxOffBuf), ImGuiInputTextFlags_CharsHexadecimal);
        ImGui::SameLine();
        if (ImGui::Button("123/Hex##Num7")) m_numpadTarget = (m_numpadTarget == 7 ? 0 : 7);
        ImGui::SameLine();
        if (ImGui::Button("0")) std::snprintf(m_ptrMaxOffBuf, sizeof(m_ptrMaxOffBuf), "0");
        ImGui::SameLine();
        if (ImGui::Button("400")) std::snprintf(m_ptrMaxOffBuf, sizeof(m_ptrMaxOffBuf), "400");
        ImGui::SameLine();
        if (ImGui::Button("1000")) std::snprintf(m_ptrMaxOffBuf, sizeof(m_ptrMaxOffBuf), "1000");

        if (m_numpadTarget == 6 || m_numpadTarget == 7) {
            DrawHexNumpad(s);
        }

        uintptr_t targetAddr = static_cast<uintptr_t>(std::strtoull(m_ptrTargetBuf, nullptr, 16));
        uintptr_t maxOff = static_cast<uintptr_t>(std::strtoull(m_ptrMaxOffBuf, nullptr, 16));

        if (m_ptrSubMode == 1) {
            ImGui::Text("Depth:"); ImGui::SameLine();
            ImGui::SetNextItemWidth(120.0f * s);
            ImGui::SliderInt("##PtrDepth", &m_ptrDepth, 1, 5);
            ImGui::SameLine();
        }

        if (scanning) ImGui::BeginDisabled();
        if (m_ptrSubMode == 0) {
            if (ImGui::Button("> Pointer Search")) {
                if (m_drillLeafAddr == 0) m_drillLeafAddr = targetAddr;
                PointerSearch(targetAddr, maxOff);
            }
        } else {
            if (ImGui::Button("> Start Pointer Scan")) {
                AutoPointerScan(targetAddr, maxOff, m_ptrDepth);
            }
        }
        if (scanning) ImGui::EndDisabled();

        if (!m_drillOffsets.empty()) {
            ImGui::SameLine();
            if (ImGui::Button("Reset Chain")) {
                m_drillOffsets.clear();
                if (m_drillLeafAddr != 0) {
                    std::snprintf(m_ptrTargetBuf, sizeof(m_ptrTargetBuf), "0x%llX", static_cast<unsigned long long>(m_drillLeafAddr));
                }
            }
        }

        std::string pStatus;
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            pStatus = m_ptrStatusText;
        }
        ImGui::TextColored(accent, "> %s", pStatus.c_str());
        if (scanning) {
            ImGui::SameLine();
            ImGui::ProgressBar(m_scanProgress.load(), ImVec2(availW * 0.35f, 0.0f));
        }

        if (m_ptrSubMode == 0) {
            std::vector<PointerHit> hitsSnap;
            {
                std::lock_guard<std::mutex> lock(m_ptrMutex);
                size_t cap = std::min(m_ptrHits.size(), static_cast<size_t>(150));
                hitsSnap.assign(m_ptrHits.begin(), m_ptrHits.begin() + cap);
            }

            float ptrColW = ImGui::CalcTextSize("base+0x7FFFFFFF").x + st.CellPadding.x * 2.0f + 8.0f * s;
            const char* pBtns[] = { "Ptr", "Cp", "Go", "Use" };
            float pActW = st.CellPadding.x * 2.0f + st.ItemSpacing.x * 3.0f + 12.0f * s;
            for (const char* b : pBtns) pActW += ImGui::CalcTextSize(b).x + st.FramePadding.x * 2.0f;

            if (ImGui::BeginTable("##PtrHits", 3,
                                  ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingFixedFit,
                                  ImVec2(0, 0))) {
                ImGui::TableSetupColumn("Ptr Addr", ImGuiTableColumnFlags_WidthFixed, ptrColW);
                ImGui::TableSetupColumn("Points To (+Off)", ImGuiTableColumnFlags_WidthStretch);
                ImGui::TableSetupColumn("Actions", ImGuiTableColumnFlags_WidthFixed, pActW);
                ImGui::TableHeadersRow();
                MenuUI::ApplyTouchScroll();

                for (size_t i = 0; i < hitsSnap.size(); ++i) {
                    const auto& h = hitsSnap[i];
                    ImGui::TableNextRow();
                    ImGui::PushID(static_cast<int>(i + 70000));

                    ImGui::TableSetColumnIndex(0);
                    if (h.isStaticMcpe) {
                        ImGui::TextColored(ImVec4(0.35f, 0.95f, 0.55f, 1.0f), "base+0x%llX",
                                           static_cast<unsigned long long>(h.mcpeBaseOffset));
                    } else {
                        ImGui::Text("0x%llX", static_cast<unsigned long long>(h.ptrAddr));
                    }

                    ImGui::TableSetColumnIndex(1);
                    ImGui::Text("0x%llX (+0x%llX)",
                                static_cast<unsigned long long>(h.pointedVal),
                                static_cast<unsigned long long>(h.offset));

                    ImGui::TableSetColumnIndex(2);
                    if (ImGui::Button("Ptr") && !scanning) {
                        m_drillOffsets.push_back(h.offset);
                        std::snprintf(m_ptrTargetBuf, sizeof(m_ptrTargetBuf), "0x%llX", static_cast<unsigned long long>(h.ptrAddr));
                        PointerSearch(h.ptrAddr, maxOff);
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Cp")) {
                        CopyAddress(h.ptrAddr);
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Go")) {
                        m_viewerBase = (h.ptrAddr >= 0x20) ? (h.ptrAddr - 0x20) : h.ptrAddr;
                        activeTabOut = 4;
                    }
                    ImGui::SameLine();
                    if (h.isStaticMcpe && ImGui::Button("Use")) {
                        char tmp[32]{};
                        std::snprintf(tmp, sizeof(tmp), "base+0x%llX", static_cast<unsigned long long>(h.mcpeBaseOffset));
                        std::string fullPath = tmp;
                        // Thu tu chuan: base+staticOff, h.offset (cap tren nhat), ... -> leaf
                        std::snprintf(tmp, sizeof(tmp), ", 0x%llX", static_cast<unsigned long long>(h.offset));
                        fullPath += tmp;
                        for (auto it = m_drillOffsets.rbegin(); it != m_drillOffsets.rend(); ++it) {
                            std::snprintf(tmp, sizeof(tmp), ", 0x%llX", static_cast<unsigned long long>(*it));
                            fullPath += tmp;
                        }
                        std::snprintf(m_ptrPathBuf, sizeof(m_ptrPathBuf), "%s", fullPath.c_str());
                        activeTabOut = 1;
                    }

                    ImGui::PopID();
                }
                ImGui::EndTable();
            }
        } else {
            std::vector<PointerChainResult> chainSnap;
            {
                std::lock_guard<std::mutex> lock(m_ptrMutex);
                chainSnap = m_ptrChains;
            }

            const char* cBtns[] = { "Test", "Save", "Cp" };
            float cActW = st.CellPadding.x * 2.0f + st.ItemSpacing.x * 2.0f + 10.0f * s;
            for (const char* b : cBtns) cActW += ImGui::CalcTextSize(b).x + st.FramePadding.x * 2.0f;

            if (ImGui::BeginTable("##PtrChains", 2,
                                  ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingFixedFit,
                                  ImVec2(0, 0))) {
                ImGui::TableSetupColumn("Static Pointer Path (libminecraftpe.so)", ImGuiTableColumnFlags_WidthStretch);
                ImGui::TableSetupColumn("Actions", ImGuiTableColumnFlags_WidthFixed, cActW);
                ImGui::TableHeadersRow();
                MenuUI::ApplyTouchScroll();

                uintptr_t base = GetMcpeBaseAddress();
                for (size_t i = 0; i < chainSnap.size(); ++i) {
                    const auto& c = chainSnap[i];
                    ImGui::TableNextRow();
                    ImGui::PushID(static_cast<int>(i + 80000));

                    ImGui::TableSetColumnIndex(0);
                    ImGui::TextColored(ImVec4(0.35f, 0.95f, 0.55f, 1.0f), "%s", c.pathStr.c_str());

                    ImGui::TableSetColumnIndex(1);
                    if (ImGui::Button("Test")) {
                        uintptr_t resAddr = ReadPointerPath(base, c.offsets);
                        float fval = 0.0f;
                        bool ok = (resAddr != 0 && SafeRead(resAddr, &fval, 4));
                        std::lock_guard<std::mutex> slock(m_statusMutex);
                        if (ok) {
                            char msg[96]{};
                            std::snprintf(msg, sizeof(msg), "Test -> 0x%llX = %.4g", static_cast<unsigned long long>(resAddr), fval);
                            m_ptrStatusText = msg;
                        } else {
                            m_ptrStatusText = "Test: Khong doc duoc gia tri";
                        }
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Save")) {
                        uintptr_t resAddr = ReadPointerPath(base, c.offsets);
                        uint64_t liveRaw = 0;
                        if (resAddr != 0) SafeRead(resAddr, &liveRaw, 4);
                        SavedEntry e;
                        e.address = resAddr;
                        e.type = static_cast<ScanType>(m_scanTypeIdx);
                        e.freezeRaw = liveRaw;
                        e.pointerPath = c.pathStr;
                        {
                            std::lock_guard<std::mutex> slock(m_savedMutex);
                            m_saved.push_back(std::move(e));
                        }
                        std::snprintf(m_ptrPathBuf, sizeof(m_ptrPathBuf), "%s", c.pathStr.c_str());
                        m_lastSavedRefreshTime = -1.0;
                        if (m_onSave) m_onSave();
                        activeTabOut = 1;
                    }
                    ImGui::SameLine();
                    if (ImGui::Button("Cp")) {
                        m_copiedAddr = c.pathStr;
                        ImGui::SetClipboardText(c.pathStr.c_str());
                        std::lock_guard<std::mutex> slock(m_statusMutex);
                        m_ptrStatusText = "Da copy Path!";
                    }

                    ImGui::PopID();
                }
                ImGui::EndTable();
            }
        }
    }
    // ---------------------------------------------------------
    // TAB 3: REGIONS
    // ---------------------------------------------------------
    else if (tabIdx == 3) {
        if (ImGui::Button("Refresh")) RefreshRegions("libminecraftpe.so");
        ImGui::SameLine();
        if (ImGui::Button("All")) SelectAllRegions(true);
        ImGui::SameLine();
        if (ImGui::Button("None")) SelectAllRegions(false);

        const char* catNames[] = { "Ca (Heap)", "A (Anon)", "Cd (.so)", "Cb (.bss)", "Jh (Java)", "S (Stack)", "As (Ashmem)", "O (Other)" };
        for (int c = 0; c < 8; ++c) {
            if (c > 0 && c != 4) ImGui::SameLine();
            const bool active = m_ggCatMask[c];
            if (active) ImGui::PushStyleColor(ImGuiCol_Button, accent);
            if (ImGui::Button(catNames[c])) ToggleGGCategory(static_cast<GGRegionCat>(c));
            if (active) ImGui::PopStyleColor();
        }

        ImGui::Text(en ? "Find:" : "Tim:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(200.0f * s, availW * 0.36f));
        ImGui::InputText("##RegSearch", m_regionSearchBuf, sizeof(m_regionSearchBuf));
        ImGui::SameLine();
        ImGui::Text(en ? "Sort:" : "Sap xep:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(std::min(190.0f * s, availW * 0.34f));
        ImGui::Combo("##RegSort", &m_regionSortIdx, en ? kSortNamesEn : kSortNamesVi, 5);

        std::string queryLower = ToLowerStr(m_regionSearchBuf);

        float chkColW = ImGui::CalcTextSize("Chon").x + 16.0f * s;
        float tagColW = ImGui::CalcTextSize("Type").x + 16.0f * s;
        float szColW = ImGui::CalcTextSize("9999.9 MB").x + 16.0f * s;

        if (ImGui::BeginTable("##Regions", 4,
                              ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY,
                              ImVec2(0, 0))) {
            ImGui::TableSetupColumn(en ? "Pick" : "Chon", ImGuiTableColumnFlags_WidthFixed, chkColW);
            ImGui::TableSetupColumn("GG", ImGuiTableColumnFlags_WidthFixed, tagColW);
            ImGui::TableSetupColumn("Size", ImGuiTableColumnFlags_WidthFixed, szColW);
            ImGui::TableSetupColumn(en ? "Region Name" : "Ten vung nho", ImGuiTableColumnFlags_WidthStretch);
            ImGui::TableHeadersRow();
            MenuUI::ApplyTouchScroll();

            std::lock_guard<std::mutex> lock(m_regionsMutex);
            std::vector<size_t> indices;
            indices.reserve(m_regions.size());
            for (size_t i = 0; i < m_regions.size(); ++i) {
                if (queryLower.empty() || ToLowerStr(m_regions[i].name).find(queryLower) != std::string::npos) {
                    indices.push_back(i);
                }
            }

            std::sort(indices.begin(), indices.end(), [&](size_t a, size_t b) {
                const auto& ra = m_regions[a];
                const auto& rb = m_regions[b];
                size_t sa = ra.end - ra.start;
                size_t sb = rb.end - rb.start;
                if (m_regionSortIdx == 0) return sa > sb;
                if (m_regionSortIdx == 1) return sa < sb;
                if (m_regionSortIdx == 2) return ra.name < rb.name;
                if (m_regionSortIdx == 3) return ra.name > rb.name;
                return ra.start < rb.start;
            });

            for (size_t idx : indices) {
                ImGui::TableNextRow();
                ImGui::PushID(static_cast<int>(idx));
                ImGui::TableSetColumnIndex(0);
                ImGui::Checkbox("##r", &m_regions[idx].selected);
                ImGui::TableSetColumnIndex(1);
                ImGui::TextColored(accent, "%s", GetCategoryTag(m_regions[idx].category));
                ImGui::TableSetColumnIndex(2);
                size_t kb = (m_regions[idx].end - m_regions[idx].start) / 1024;
                if (kb >= 1024) ImGui::Text("%.1f MB", kb / 1024.0f);
                else ImGui::Text("%zu KB", kb);
                ImGui::TableSetColumnIndex(3);
                ImGui::TextUnformatted(m_regions[idx].name.c_str());
                ImGui::PopID();
            }
            ImGui::EndTable();
        }
    }
    // ---------------------------------------------------------
    // TAB 3: MEMORY VIEWER
    // ---------------------------------------------------------
    else if (tabIdx == 4) {
        ImGui::SetNextItemWidth(155.0f * s);
        ImGui::InputText("Hex Addr", m_gotoBuf, sizeof(m_gotoBuf), ImGuiInputTextFlags_CharsHexadecimal);
        ImGui::SameLine();
        if (ImGui::Button("123/Hex##Num8")) m_numpadTarget = (m_numpadTarget == 8 ? 0 : 8);
        ImGui::SameLine();
        if (ImGui::Button("Goto")) {
            m_viewerBase = static_cast<uintptr_t>(std::strtoull(m_gotoBuf, nullptr, 16));
        }
        ImGui::SameLine();
        if (ImGui::Button("Paste") && !m_copiedAddr.empty()) {
            std::snprintf(m_gotoBuf, sizeof(m_gotoBuf), "%s", m_copiedAddr.c_str());
            m_viewerBase = static_cast<uintptr_t>(std::strtoull(m_gotoBuf, nullptr, 16));
        }
        ImGui::SameLine();
        if (ImGui::Button("-0x40") && m_viewerBase >= 0x40) m_viewerBase -= 0x40;
        ImGui::SameLine();
        if (ImGui::Button("+0x40")) m_viewerBase += 0x40;

        if (m_numpadTarget == 8) {
            DrawHexNumpad(s);
        }
        if (m_viewerBase == 0) {
            ImGui::TextDisabled(en ? "> Tap 'Go' on a Scan result or enter a Hex address."
                                   : "> Chon 'Go' tu ket qua Scan hoac nhap dia chi Hex.");
        } else {
            float addrColW = ImGui::CalcTextSize("0x7FFFFFFFFFFF").x + 16.0f * s;
            float dwColW = ImGui::CalcTextSize("-2147483648").x + 16.0f * s;
            if (ImGui::BeginTable("##MemView", 3,
                                  ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY,
                                  ImVec2(0, 0))) {
                ImGui::TableSetupColumn(en ? "Address" : "Dia chi", ImGuiTableColumnFlags_WidthFixed, addrColW);
                ImGui::TableSetupColumn("DWORD", ImGuiTableColumnFlags_WidthFixed, dwColW);
                ImGui::TableSetupColumn("FLOAT", ImGuiTableColumnFlags_WidthStretch);
                ImGui::TableHeadersRow();
                MenuUI::ApplyTouchScroll();

                for (int row = 0; row < 32; ++row) {
                    uintptr_t a = m_viewerBase + static_cast<uintptr_t>(row * 4);
                    uint32_t dw = 0;
                    float fl = 0.0f;
                    bool ok = SafeRead(a, &dw, 4);
                    std::memcpy(&fl, &dw, 4);

                    ImGui::TableNextRow();
                    ImGui::TableSetColumnIndex(0);
                    ImGui::Text("0x%llX", static_cast<unsigned long long>(a));
                    ImGui::TableSetColumnIndex(1);
                    if (ok) ImGui::Text("%d", static_cast<int32_t>(dw)); else ImGui::TextDisabled("??");
                    ImGui::TableSetColumnIndex(2);
                    if (ok) ImGui::Text("%.4g", fl); else ImGui::TextDisabled("??");
                }
                ImGui::EndTable();
            }
        }
    }
    // ---------------------------------------------------------
    // TAB 4: LUA SCRIPT ENGINE
    // ---------------------------------------------------------
    else if (tabIdx == 5 && luaEngine) {
        luaEngine->DrawScriptTab(this);
    }
}

bool MemoryScanner::SafePatch(uintptr_t address, const void* inBuffer, size_t size) const {
    if (!inBuffer || size == 0 || address < 0x10000ULL) return false;
    if (SafeWrite(address, inBuffer, size)) return true;

    long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) pageSize = 4096;
    uintptr_t pageMask = static_cast<uintptr_t>(pageSize) - 1;
    uintptr_t pageStart = address & ~pageMask;
    uintptr_t pageEnd = (address + size + pageMask) & ~pageMask;
    size_t protLen = static_cast<size_t>(pageEnd - pageStart);

    // Kiem tra vung nho hop le trong /proc/self/maps truoc khi mprotect
    std::ifstream maps("/proc/self/maps");
    std::string line, origPerms;
    bool found = false;
    while (std::getline(maps, line)) {
        std::istringstream iss(line);
        std::string range, perms;
        if (!(iss >> range >> perms)) continue;
        auto dash = range.find('-');
        if (dash == std::string::npos) continue;
        uintptr_t st = std::stoull(range.substr(0, dash), nullptr, 16);
        uintptr_t en = std::stoull(range.substr(dash + 1), nullptr, 16);
        if (address >= st && address + size <= en) {
            origPerms = perms;
            found = true;
            break;
        }
    }
    if (!found) return false;

    int origProt = 0;
    if (origPerms.size() >= 3) {
        if (origPerms[0] == 'r') origProt |= PROT_READ;
        if (origPerms[1] == 'w') origProt |= PROT_WRITE;
        if (origPerms[2] == 'x') origProt |= PROT_EXEC;
    }

    if (mprotect(reinterpret_cast<void*>(pageStart), protLen, PROT_READ | PROT_WRITE | (origProt & PROT_EXEC)) != 0) {
        return false;
    }
    std::memcpy(reinterpret_cast<void*>(address), inBuffer, size);
    if ((origProt & PROT_EXEC) != 0) {
        __builtin___clear_cache(reinterpret_cast<char*>(address), reinterpret_cast<char*>(address + size));
    }
    mprotect(reinterpret_cast<void*>(pageStart), protLen, origProt);
    return true;
}

std::string MemoryScanner::GetScanSummaryForAI(size_t maxItems) const {
    std::lock_guard<std::mutex> lock(m_resultsMutex);
    ScanType curType = static_cast<ScanType>(m_scanTypeIdx);
    size_t total = m_results.size();
    std::ostringstream oss;
    oss << "count=" << total;
    if (total > 0) {
        oss << ", top=[";
        size_t lim = std::min(total, maxItems);
        for (size_t i = 0; i < lim; ++i) {
            if (i > 0) oss << ", ";
            uint64_t liveRaw = m_results[i].lastRaw;
            SafeRead(m_results[i].address, &liveRaw, GetTypeSize(curType));
            oss << "0x" << std::hex << m_results[i].address << std::dec
                << "(" << FormatRawValue(liveRaw, curType) << ")";
        }
        oss << "]";
    }
    return oss.str();
}

bool MemoryScanner::SaveOrFreezeAddressForAI(uintptr_t addr, ScanType type, bool freeze, const std::string& valStr, const std::string& label) {
    if (addr < 0x10000ULL) return false;
    uint64_t raw = 0;
    bool hasVal = !valStr.empty() && ParseRawValue(valStr, type, raw);
    if (!hasVal) {
        if (!SafeRead(addr, &raw, GetTypeSize(type))) return false;
    } else if (!valStr.empty()) {
        SafeWrite(addr, &raw, GetTypeSize(type));
    }

    {
        std::lock_guard<std::mutex> lock(m_savedMutex);
        bool updated = false;
        for (auto& item : m_saved) {
            if (item.address == addr) {
                item.type = type;
                item.frozen = freeze;
                item.freezeRaw = raw;

                if (!label.empty()) item.label = label;
                updated = true;
                break;
            }
        }
        if (!updated) {
            SavedEntry entry;
            entry.address = addr;
            entry.type = type;
            entry.frozen = freeze;
            entry.freezeRaw = raw;

            entry.label = label.empty() ? "AI Saved" : label;
            CaptureAnchor(entry);
            m_saved.push_back(std::move(entry));
        }
    }
    if (m_onSave) m_onSave();
    return true;
}

void MemoryScanner::AutoFindVec3Async(float tx, float ty, float tz, std::function<void(uintptr_t yAddr)> onFound) {
    if (m_isScanning.load()) return;
    JoinWorkerIfNeeded();

    if (!m_regionsInitialized) RefreshRegions("libminecraftpe.so");
    std::vector<MemoryRegion> regionsSnap;
    {
        std::lock_guard<std::mutex> lock(m_regionsMutex);
        for (const auto& r : m_regions) {
            if (r.selected && r.permissions.find('w') != std::string::npos && (r.category == GGRegionCat::A || r.category == GGRegionCat::Ca || r.category == GGRegionCat::Cb)) {
                regionsSnap.push_back(r);
            }
        }
    }

    m_isScanning.store(true);
    m_scanProgress.store(0.0f);
    {
        std::lock_guard<std::mutex> slock(m_statusMutex);
        m_statusText = "Dang tu dong tim XYZ (0.2s)...";
    }

    m_workerThread = std::thread([this, regionsSnap = std::move(regionsSnap), tx, ty, tz, onFound = std::move(onFound)]() {
        std::vector<uintptr_t> hits;
        std::vector<uint8_t> buf(kScanBlockSize);
        const float tol = 1.6f;

        for (size_t ri = 0; ri < regionsSnap.size(); ++ri) {
            const auto& reg = regionsSnap[ri];
            for (uintptr_t addr = reg.start; addr + 12 <= reg.end; addr += kScanBlockSize) {
                size_t toRead = static_cast<size_t>(std::min<uintptr_t>(kScanBlockSize, reg.end - addr));
                if (toRead < 12) break;
                struct iovec local{ buf.data(), toRead };
                struct iovec remote{ reinterpret_cast<void*>(addr), toRead };
                ssize_t n = process_vm_readv(getpid(), &local, 1, &remote, 1, 0);
                if (n < 12) continue;

                size_t limit = static_cast<size_t>(n) - 12;
                for (size_t off = 0; off <= limit; off += 4) {
                    float fx = 0, fy = 0, fz = 0;
                    std::memcpy(&fx, buf.data() + off, 4);
                    std::memcpy(&fy, buf.data() + off + 4, 4);
                    std::memcpy(&fz, buf.data() + off + 8, 4);
                    if (!std::isfinite(fx) || !std::isfinite(fy) || !std::isfinite(fz)) continue;
                    if (std::fabs(fx - tx) <= tol && (std::fabs(fy - ty) <= tol || std::fabs(fy - (ty + 1.62f)) <= tol) && std::fabs(fz - tz) <= tol) {
                        hits.push_back(addr + off + 4); // Y addr
                        if (hits.size() >= 16) break;
                    }
                }
                if (hits.size() >= 16) break;
            }
            m_scanProgress.store(static_cast<float>(ri + 1) / std::max<size_t>(1, regionsSnap.size()));
            if (hits.size() >= 16) break;
        }

        uintptr_t bestY = hits.empty() ? 0 : hits[0];
        if (bestY != 0) {
            SaveOrFreezeAddressForAI(bestY, ScanType::Float, false, "", "Player Y (Auto)");
        }
        {
            std::lock_guard<std::mutex> slock(m_statusMutex);
            if (bestY != 0) {
                char msg[96]{};
                std::snprintf(msg, sizeof(msg), "Auto Lock Y OK: 0x%llX (%zu ket qua)",
                              static_cast<unsigned long long>(bestY), hits.size());
                m_statusText = msg;
            } else {
                m_statusText = "Khong tim thay XYZ! Kiem tra lai toa do dang dung.";
            }
        }
        m_isScanning.store(false);
        if (bestY != 0 && onFound) onFound(bestY);
    });
}
