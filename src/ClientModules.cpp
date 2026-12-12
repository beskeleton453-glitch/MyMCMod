#include "ClientModules.hpp"
#include "GameAPI.hpp"
#include "MemoryScanner.hpp"
#include "Menu.hpp"
#include "dobby.h"
#include "imgui.h"
#include "imgui_internal.h"
#include "xdl.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <sys/mman.h>
#include <sys/uio.h>
#include <unistd.h>
#include <vector>

std::atomic<uintptr_t> ClientModules::s_hookedYAddr{0};

namespace {
struct OffsetDiag {
    const char* name;
    uintptr_t offset;
    const char* kind;
};

constexpr OffsetDiag kAllOffsets[] = {
    { "PlayerFlyingMoveSpeed", AetherOffsets::PlayerFlyingMoveSpeed, "Var/Float" },
    { "PlayerFlyingTravelComponent", AetherOffsets::PlayerFlyingTravelComponent, "ECS" },
    { "MobMovementFriction", AetherOffsets::MobMovementFriction, "Func" },
    { "TickLocalPlayerSetPosition", AetherOffsets::TickLocalPlayerSetPosition, "Func" },
    { "TickSetPositionDimensionChunkMove", AetherOffsets::TickSetPositionDimensionChunkMove, "Func" },
    { "LevelRendererCamera_render", AetherOffsets::LevelRendererCamera_render, "Func" },
    { "LevelRendererCamera_render_vtable", AetherOffsets::LevelRendererCamera_render_vtable, "Vtable" },
    { "LevelRendererCamera_RenderBlockEntities", AetherOffsets::LevelRendererCamera_RenderBlockEntities, "Func" },
    { "LevelBuilder_scheduleChunkBuild", AetherOffsets::LevelBuilder_scheduleChunkBuild, "Func" },
    { "LevelRendererCamera_updatePerChunkFaceSortState", AetherOffsets::LevelRendererCamera_updatePerChunkFaceSortState, "Func" },
    { "FreeCameraControlledComponent", AetherOffsets::FreeCameraControlledComponent, "ECS" },
    { "ItemUseOnActorInventoryTransaction_handle", AetherOffsets::ItemUseOnActorInventoryTransaction_handle, "Func" },
    { "_tickActorUpdatePositionAndAABBSystem2", AetherOffsets::_tickActorUpdatePositionAndAABBSystem2, "Func/Hitbox" },
    { "ItemStackNetManagerServer_OffhandContainer", AetherOffsets::ItemStackNetManagerServer_OffhandContainer, "Func" }
};

struct CachedMapRange {
    uintptr_t start;
    uintptr_t end;
    std::string perms;
    std::string name;
};

std::vector<CachedMapRange> ReadAllMapsOnce() {
    std::vector<CachedMapRange> out;
    std::ifstream maps("/proc/self/maps");
    std::string line;
    while (std::getline(maps, line)) {
        std::istringstream iss(line);
        std::string range, perms, off, dev, inode, path;
        if (!(iss >> range >> perms)) continue;
        iss >> off >> dev >> inode;
        std::getline(iss, path);
        auto dash = range.find('-');
        if (dash == std::string::npos) continue;
        uintptr_t st = std::stoull(range.substr(0, dash), nullptr, 16);
        uintptr_t en = std::stoull(range.substr(dash + 1), nullptr, 16);
        if (en > st) out.push_back({st, en, perms, path});
    }
    return out;
}

const char* FindPermsCached(uintptr_t addr, const std::vector<CachedMapRange>& maps) {
    if (addr == 0) return "---";
    for (const auto& r : maps) {
        if (addr >= r.start && addr < r.end) return r.perms.c_str();
    }
    return "unmapped";
}

uintptr_t FindMcpeBaseDirect() {
    uintptr_t base = g_GameState.mcpeBase.load();
    if (base != 0) return base;
    xdl_info_t info{};
    void* h = xdl_open("libminecraftpe.so", XDL_DEFAULT);
    if (h) {
        if (xdl_info(h, XDL_DI_DLINFO, &info) == 0 && info.dli_fbase) {
            base = reinterpret_cast<uintptr_t>(info.dli_fbase);
            g_GameState.mcpeBase.store(base);
        }
        xdl_close(h);
    }
    return base;
}

bool ClientSafeRead(uintptr_t addr, void* out, size_t sz) {
    if (addr < 0x100000ULL || addr > 0x7FFFFFFFFFFFULL || !out || sz == 0) return false;
    struct iovec loc{ out, sz };
    struct iovec rem{ reinterpret_cast<void*>(addr), sz };
    return process_vm_readv(getpid(), &loc, 1, &rem, 1, 0) == static_cast<ssize_t>(sz);
}

bool ClientSafeWrite(uintptr_t addr, const void* in, size_t sz) {
    if (addr < 0x100000ULL || addr > 0x7FFFFFFFFFFFULL || !in || sz == 0) return false;
    struct iovec loc{ const_cast<void*>(in), sz };
    struct iovec rem{ reinterpret_cast<void*>(addr), sz };
    return process_vm_writev(getpid(), &loc, 1, &rem, 1, 0) == static_cast<ssize_t>(sz);
}

bool ClientSafePatch(uintptr_t addr, const void* in, size_t sz) {
    if (ClientSafeWrite(addr, in, sz)) return true;
    long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) pageSize = 4096;
    uintptr_t mask = static_cast<uintptr_t>(pageSize) - 1;
    uintptr_t st = addr & ~mask;
    uintptr_t en = (addr + sz + mask) & ~mask;
    auto maps = ReadAllMapsOnce();
    const char* perms = FindPermsCached(addr, maps);
    if (perms[0] != 'r') return false;
    int origProt = PROT_READ | ((perms[1] == 'w') ? PROT_WRITE : 0) | ((perms[2] == 'x') ? PROT_EXEC : 0);
    if (mprotect(reinterpret_cast<void*>(st), static_cast<size_t>(en - st),
                 PROT_READ | PROT_WRITE | (origProt & PROT_EXEC)) != 0) {
        return false;
    }
    std::memcpy(reinterpret_cast<void*>(addr), in, sz);
    if (origProt & PROT_EXEC) {
        __builtin___clear_cache(reinterpret_cast<char*>(addr), reinterpret_cast<char*>(addr + sz));
    }
    mprotect(reinterpret_cast<void*>(st), static_cast<size_t>(en - st), origProt);
    return true;
}

using SetPosFn = void (*)(uintptr_t, uintptr_t, uintptr_t, uintptr_t);
SetPosFn orig_SetPos = nullptr;
std::atomic<uint32_t> s_probeSkip{0};

void Hook_SetPosition(uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3) {
    if (orig_SetPos) orig_SetPos(a0, a1, a2, a3);

    if (ClientModules::s_hookedYAddr.load(std::memory_order_relaxed) != 0) return;
    if ((s_probeSkip.fetch_add(1, std::memory_order_relaxed) & 0x3F) != 0) return;

    if (a0 >= 0x1000000000ULL && a0 < 0x7FFFFFFFFFFFULL &&
        a1 >= 0x1000000000ULL && a1 < 0x7FFFFFFFFFFFULL) {
        float vec[3]{};
        if (ClientSafeRead(a1, vec, sizeof(vec)) &&
            std::isfinite(vec[0]) && std::isfinite(vec[1]) && std::isfinite(vec[2]) &&
            (std::fabs(vec[0]) > 0.05f || std::fabs(vec[2]) > 0.05f) &&
            std::fabs(vec[0]) < 30000000.0f && vec[1] > -128.0f && vec[1] < 512.0f && std::fabs(vec[2]) < 30000000.0f) {
            uint8_t objBuf[0x800]{};
            if (ClientSafeRead(a0, objBuf, sizeof(objBuf))) {
                for (size_t off = 0; off + 12 <= sizeof(objBuf); off += 4) {
                    float fx, fy, fz;
                    std::memcpy(&fx, objBuf + off, 4);
                    std::memcpy(&fy, objBuf + off + 4, 4);
                    std::memcpy(&fz, objBuf + off + 8, 4);
                    if (std::fabs(fx - vec[0]) < 0.01f &&
                        std::fabs(fy - vec[1]) < 0.01f &&
                        std::fabs(fz - vec[2]) < 0.01f) {
                        g_GameState.localPlayer.store(a0);
                        g_GameState.offPosX.store(off);
                        g_GameState.offPosY.store(off + 4);
                        g_GameState.offPosZ.store(off + 8);
                        ClientModules::s_hookedYAddr.store(a0 + off + 4);
                        return;
                    }
                }
            }
        }
    }
}
} // namespace

ClientModules::~ClientModules() {
    if (m_lockThread.joinable()) m_lockThread.join();
}

void ClientModules::InstallCustomSetPosHook(uintptr_t offset) {
    if (m_hookInstalled) {
        m_statusText = "Hook đã được cài đặt trước đó!";
        return;
    }
    uintptr_t base = FindMcpeBaseDirect();
    if (base == 0) {
        m_statusText = "Chưa tìm thấy libminecraftpe.so!";
        return;
    }
    if ((offset & 3ULL) != 0) {
        m_statusText = "Lỗi: Offset không chia hết cho 4 (không phải hàm ARM64)!";
        return;
    }
    uintptr_t target = base + offset;
    auto maps = ReadAllMapsOnce();
    const char* perms = FindPermsCached(target, maps);
    if (perms[0] != 'r' || perms[2] != 'x') {
        m_statusText = std::string("Lỗi: Địa chỉ không nằm trong vùng code r-xp (") + perms + ")";
        return;
    }
    if (DobbyHook(reinterpret_cast<void*>(target),
                  reinterpret_cast<void*>(Hook_SetPosition),
                  reinterpret_cast<void**>(&orig_SetPos)) == 0) {
        m_hookInstalled = true;
        m_statusText = "Đã cài Hook SetPos thành công! Hãy di chuyển trong game.";
    } else {
        m_statusText = "DobbyHook thất bại tại offset này!";
    }
}

void ClientModules::StartIndependentLockXYZ(float tx, float ty, float tz) {
    if (m_isLocking.load()) return;
    if (m_lockThread.joinable()) m_lockThread.join();
    m_isLocking.store(true);
    m_statusText = "Đang quét Player XYZ (hỗ trợ cả Y mắt +1.62)...";

    m_lockThread = std::thread([this, tx, ty, tz]() {
        auto maps = ReadAllMapsOnce();
        std::vector<uint8_t> buf(8192);
        struct Cand { uintptr_t yAddr; int score; };
        std::vector<Cand> cands;
        const float tolXZ = 1.35f;
        const float tolY = 1.35f;

        for (const auto& r : maps) {
            if (r.perms.find("rw") == std::string::npos) continue;
            if (r.name.find("dalvik") != std::string::npos || r.name.find("/art") != std::string::npos ||
                r.name.find("oat") != std::string::npos || r.name.find("[stack") != std::string::npos ||
                r.name.find("ashmem") != std::string::npos) continue;
            // Bo qua .so he thong (/system/lib64/...), NHUNG giu lai [anon:libc_malloc], scudo, anonymous!
            if (r.name.find(".so") != std::string::npos && r.name.find("minecraft") == std::string::npos) continue;

            bool isHeap = (r.name.find("libc_malloc") != std::string::npos ||
                           r.name.find("scudo") != std::string::npos ||
                           r.name.find("bionic_alloc") != std::string::npos ||
                           r.name.find("jemalloc") != std::string::npos ||
                           r.name.find("anon:") != std::string::npos ||
                           r.name.find("[anonymous]") != std::string::npos ||
                           r.name.empty());

            for (uintptr_t addr = r.start; addr + 12 <= r.end; addr += (8192 - 24)) {
                size_t toRead = static_cast<size_t>(std::min<uintptr_t>(8192, r.end - addr));
                if (toRead < 12) break;
                struct iovec loc{ buf.data(), toRead };
                struct iovec rem{ reinterpret_cast<void*>(addr), toRead };
                ssize_t n = process_vm_readv(getpid(), &loc, 1, &rem, 1, 0);
                if (n < 12) continue;

                size_t limit = static_cast<size_t>(n) - 12;
                for (size_t off = 0; off <= limit; off += 4) {
                    float fx = 0, fy = 0, fz = 0;
                    std::memcpy(&fx, buf.data() + off, 4);
                    std::memcpy(&fy, buf.data() + off + 4, 4);
                    std::memcpy(&fz, buf.data() + off + 8, 4);
                    if (!std::isfinite(fx) || !std::isfinite(fy) || !std::isfinite(fz)) continue;
                    if (std::fabs(fx - tx) > tolXZ || std::fabs(fz - tz) > tolXZ) continue;

                    float dFeet = std::fabs(fy - ty);
                    float dEye  = std::fabs(fy - (ty + 1.62f));
                    if (dFeet > tolY && dEye > tolY) continue;

                    int sc = isHeap ? 20 : 0;
                    if (dEye <= 0.40f) sc += 50;
                    else if (dFeet <= 0.40f) sc += 30;

                    // Kiem tra chu ky StateVectorComponent: [x,y,z, xOld,yOld,zOld]
                    if (off + 24 <= static_cast<size_t>(n)) {
                        float fx2 = 0, fy2 = 0, fz2 = 0;
                        std::memcpy(&fx2, buf.data() + off + 12, 4);
                        std::memcpy(&fy2, buf.data() + off + 16, 4);
                        std::memcpy(&fz2, buf.data() + off + 20, 4);
                        if (std::fabs(fx - fx2) < 0.5f && std::fabs(fy - fy2) < 0.5f && std::fabs(fz - fz2) < 0.5f) {
                            sc += 100;
                        }
                    }
                    cands.push_back({addr + off + 4, sc});
                    if (cands.size() >= 64) break;
                }
                if (cands.size() >= 64) break;
            }
            if (cands.size() >= 64) break;
        }

        std::sort(cands.begin(), cands.end(), [](const Cand& a, const Cand& b) {
            return a.score > b.score;
        });

        m_xyzCandidates.clear();
        for (size_t i = 0; i < std::min<size_t>(16, cands.size()); ++i) {
            if (std::find(m_xyzCandidates.begin(), m_xyzCandidates.end(), cands[i].yAddr) == m_xyzCandidates.end()) {
                m_xyzCandidates.push_back(cands[i].yAddr);
            }
        }
        m_candIdx = 0;

        if (!m_xyzCandidates.empty()) {
            m_clientYAddr = m_xyzCandidates[0];
            s_hookedYAddr.store(m_clientYAddr);
            char msg[128]{};
            std::snprintf(msg, sizeof(msg), "Tìm thấy %zu vị trí! Đã chọn #1 @ 0x%llX",
                          m_xyzCandidates.size(), static_cast<unsigned long long>(m_clientYAddr));
            m_statusText = msg;
        } else {
            m_statusText = "Không tìm thấy XYZ! Kiểm tra lại tọa độ góc màn hình.";
        }
        m_isLocking.store(false);
    });
}

bool ClientModules::ResolvePosAddresses(uintptr_t& outX, uintptr_t& outY, uintptr_t& outZ) {
    uintptr_t hookedY = s_hookedYAddr.load();
    if (hookedY > 16) m_clientYAddr = hookedY;

    uintptr_t lp = g_GameState.localPlayer.load();
    if (lp != 0) {
        outX = lp + g_GameState.offPosX.load();
        outY = lp + g_GameState.offPosY.load();
        outZ = lp + g_GameState.offPosZ.load();
        return true;
    }

    if (m_clientYAddr > 16) {
        outX = m_clientYAddr - 4;
        outY = m_clientYAddr;
        outZ = m_clientYAddr + 4;
        return true;
    }

    outX = outY = outZ = 0;
    return false;
}

void ClientModules::Tick(MemoryScanner* scanner) {
    (void)scanner;
    uintptr_t xAddr = 0, yAddr = 0, zAddr = 0;
    if (!ResolvePosAddresses(xAddr, yAddr, zAddr) || yAddr == 0) {
        m_hasHoverY = false;
        m_hasLastPos = false;
        return;
    }

    float curX = 0.0f, curY = 0.0f, curZ = 0.0f;
    if (!ClientSafeRead(xAddr, &curX, sizeof(float)) ||
        !ClientSafeRead(yAddr, &curY, sizeof(float)) ||
        !ClientSafeRead(zAddr, &curZ, sizeof(float))) {
        m_hasHoverY = false;
        m_hasLastPos = false;
        return;
    }

    if (!m_hasLastPos) {
        m_lastX = curX;
        m_lastY = curY;
        m_lastZ = curZ;
        m_hasLastPos = true;
    }

    if (state.speedEnabled.load()) {
        float dx = curX - m_lastX;
        float dz = curZ - m_lastZ;
        float distSq = dx * dx + dz * dz;
        if (distSq > 0.0002f && distSq < 0.70f) {
            float extra = (state.speedMultiplier.load() - 1.0f) * 0.45f;
            if (extra > 0.01f) {
                curX += dx * extra;
                curZ += dz * extra;
                ClientSafeWrite(xAddr, &curX, sizeof(float));
                ClientSafeWrite(zAddr, &curZ, sizeof(float));
            }
        }
    }

    if (state.flyEnabled.load()) {
        if (!m_hasHoverY) {
            m_hoverY = curY;
            m_hasHoverY = true;
        }
        ClientSafeWrite(yAddr, &m_hoverY, sizeof(float));
        m_lastX = curX;
        m_lastY = m_hoverY;
        m_lastZ = curZ;
        return;
    }
    m_hasHoverY = false;

    float dy = curY - m_lastY;
    if (state.highJumpEnabled.load()) {
        double now = ImGui::GetTime();
        if (dy > 0.08f && dy < 0.75f && (now - m_lastJumpBoostTime) > 0.45) {
            float boost = (state.highJumpPower.load() - 1.0f) * 0.70f;
            if (boost > 0.05f) {
                curY += boost;
                ClientSafeWrite(yAddr, &curY, sizeof(float));
                m_lastJumpBoostTime = now;
            }
        }
    }

    if (state.noFallEnabled.load() && dy < -0.45f && dy > -12.0f) {
        curY = m_lastY - 0.30f;
        ClientSafeWrite(yAddr, &curY, sizeof(float));
    }

    m_lastX = curX;
    m_lastY = curY;
    m_lastZ = curZ;
}

void ClientModules::ApplyFlySpeed(MemoryScanner* scanner, bool enable, float speed) {
    (void)scanner;
    uintptr_t base = FindMcpeBaseDirect();
    uintptr_t xAddr = 0, yAddr = 0, zAddr = 0;
    bool hasPos = ResolvePosAddresses(xAddr, yAddr, zAddr);

    if (enable && hasPos) {
        float curY = 0.0f;
        if (ClientSafeRead(yAddr, &curY, sizeof(float))) {
            m_hoverY = curY;
            m_hasHoverY = true;
        }
    } else if (!enable) {
        m_hasHoverY = false;
    }

    bool patchedFlyVar = false;
    if (base != 0) {
        uintptr_t addr = base + AetherOffsets::PlayerFlyingMoveSpeed;
        float cur = 0.0f;
        if (ClientSafeRead(addr, &cur, sizeof(float)) && cur >= 0.005f && cur <= 3.0f) {
            if (enable) {
                if (!m_hasOrigFlySpeed) {
                    m_origFlySpeed = cur;
                    m_hasOrigFlySpeed = true;
                }
                patchedFlyVar = ClientSafePatch(addr, &speed, sizeof(float));
            } else if (m_hasOrigFlySpeed) {
                patchedFlyVar = ClientSafePatch(addr, &m_origFlySpeed, sizeof(float));
            }
        }
    }

    if (enable) {
        if (patchedFlyVar && hasPos) m_statusText = "FlySpeed + Fly Hover: ĐÃ BẬT";
        else if (hasPos) m_statusText = "Fly Hover: ĐÃ BẬT (dùng Fly +1 / -1 để bay)";
        else m_statusText = "Chưa khóa Player XYZ! Hãy nhập tọa độ màn hình rồi bấm Lock Player.";
    } else {
        m_statusText = "Fly: ĐÃ TẮT";
    }
}

bool ClientModules::SetModuleFromAI(const std::string& name, bool enabled, float val, float x, float y, float z, MemoryScanner* scanner) {
    if (name == "fly") {
        state.flyEnabled.store(enabled);
        if (val > 0.0f) state.flySpeed.store(std::clamp(val, 0.05f, 3.0f));
        ApplyFlySpeed(scanner, enabled, state.flySpeed.load());
        return true;
    }
    if (name == "speed") {
        state.speedEnabled.store(enabled);
        if (val > 0.0f) state.speedMultiplier.store(std::clamp(val, 0.5f, 5.0f));
        m_statusText = enabled ? "Speed: ĐÃ BẬT" : "Speed: ĐÃ TẮT";
        return true;
    }
    if (name == "airjump") { state.airJumpEnabled.store(enabled); return true; }
    if (name == "noslow") { state.noSlowEnabled.store(enabled); return true; }
    if (name == "highjump") {
        state.highJumpEnabled.store(enabled);
        if (val > 0.0f) state.highJumpPower.store(std::clamp(val, 1.0f, 5.0f));
        return true;
    }
    if (name == "killaura") {
        state.killauraEnabled.store(enabled);
        if (val > 0.0f) state.killauraRange.store(std::clamp(val, 2.0f, 8.0f));
        return true;
    }
    if (name == "hitbox") {
        state.hitboxEnabled.store(enabled);
        if (val > 0.0f) {
            state.hitboxWidth.store(std::clamp(val, 0.6f, 6.0f));
            state.hitboxHeight.store(std::clamp(val, 0.6f, 6.0f));
        }
        m_statusText = enabled ? "Hitbox: ĐÃ BẬT" : "Hitbox: ĐÃ TẮT";
        return true;
    }
    if (name == "reach") {
        state.reachEnabled.store(enabled);
        if (val > 0.0f) state.reachDist.store(std::clamp(val, 3.0f, 8.0f));
        return true;
    }
    if (name == "antikb") { state.antiKbEnabled.store(enabled); return true; }
    if (name == "autoclicker") { state.autoClickerEnabled.store(enabled); return true; }
    if (name == "freecam") { state.freecamEnabled.store(enabled); return true; }
    if (name == "esp") { state.espEnabled.store(enabled); return true; }
    if (name == "xray") { state.xrayEnabled.store(enabled); return true; }
    if (name == "fullbright") { state.fullbrightEnabled.store(enabled); return true; }
    if (name == "nohurtcam") { state.noHurtCamEnabled.store(enabled); return true; }
    if (name == "hud") { state.hudOverlayEnabled.store(enabled); return true; }
    if (name == "offhand" || name == "autototem") { state.autoOffhandEnabled.store(enabled); return true; }
    if (name == "nofall") { state.noFallEnabled.store(enabled); return true; }
    if (name == "fastbreak") { state.fastBreakEnabled.store(enabled); return true; }
    if (name == "scaffold") { state.scaffoldEnabled.store(enabled); return true; }
    if (name == "tp") {
        uintptr_t xAddr = 0, yAddr = 0, zAddr = 0;
        if (ResolvePosAddresses(xAddr, yAddr, zAddr)) {
            bool ok = ClientSafeWrite(xAddr, &x, sizeof(float)) &&
                      ClientSafeWrite(yAddr, &y, sizeof(float)) &&
                      ClientSafeWrite(zAddr, &z, sizeof(float));
            if (ok) {
                m_hoverY = y;
                m_lastY = y;
                m_statusText = "Dịch chuyển thành công!";
                return true;
            }
        }
    }
    return false;
}

std::string ClientModules::GetStateSummary() const {
    char buf[384]{};
    std::snprintf(buf, sizeof(buf),
                  "fly=%d(%.2f), speed=%d(%.2f), killaura=%d(%.1f), hitbox=%d(%.1f), reach=%d(%.1f), "
                  "freecam=%d, esp=%d, xray=%d, fullbright=%d, offhand=%d, nofall=%d, scaffold=%d",
                  state.flyEnabled.load() ? 1 : 0, state.flySpeed.load(),
                  state.speedEnabled.load() ? 1 : 0, state.speedMultiplier.load(),
                  state.killauraEnabled.load() ? 1 : 0, state.killauraRange.load(),
                  state.hitboxEnabled.load() ? 1 : 0, state.hitboxWidth.load(),
                  state.reachEnabled.load() ? 1 : 0, state.reachDist.load(),
                  state.freecamEnabled.load() ? 1 : 0,
                  state.espEnabled.load() ? 1 : 0,
                  state.xrayEnabled.load() ? 1 : 0,
                  state.fullbrightEnabled.load() ? 1 : 0,
                  state.autoOffhandEnabled.load() ? 1 : 0,
                  state.noFallEnabled.load() ? 1 : 0,
                  state.scaffoldEnabled.load() ? 1 : 0);
    return std::string(buf);
}

void ClientModules::DrawHudOverlay(MemoryScanner* scanner, HitRect& outLuaGuiRect) {
    (void)scanner;
    uintptr_t xAddr = 0, yAddr = 0, zAddr = 0;
    bool hasPos = ResolvePosAddresses(xAddr, yAddr, zAddr);

    if (state.hudOverlayEnabled.load()) {
        std::vector<std::string> active;
        if (state.flyEnabled.load()) active.push_back("Fly");
        if (state.speedEnabled.load()) active.push_back("Speed");
        if (state.airJumpEnabled.load()) active.push_back("AirJump");
        if (state.noSlowEnabled.load()) active.push_back("NoSlow");
        if (state.highJumpEnabled.load()) active.push_back("HighJump");
        if (state.killauraEnabled.load()) active.push_back("KillAura");
        if (state.hitboxEnabled.load()) active.push_back("Hitbox");
        if (state.reachEnabled.load()) active.push_back("Reach");
        if (state.antiKbEnabled.load()) active.push_back("AntiKB");
        if (state.autoClickerEnabled.load()) active.push_back("AutoClick");
        if (state.espEnabled.load()) active.push_back("ESP");
        if (state.xrayEnabled.load()) active.push_back("Xray");
        if (state.fullbrightEnabled.load()) active.push_back("Fullbright");
        if (state.freecamEnabled.load()) active.push_back("Freecam");
        if (state.noHurtCamEnabled.load()) active.push_back("NoHurtCam");
        if (state.autoOffhandEnabled.load()) active.push_back("AutoOffhand");
        if (state.noFallEnabled.load()) active.push_back("NoFall");
        if (state.fastBreakEnabled.load()) active.push_back("FastBreak");
        if (state.scaffoldEnabled.load()) active.push_back("Scaffold");

        ImGuiIO& io = ImGui::GetIO();
        float pad = 12.0f;
        ImGui::SetNextWindowPos(ImVec2(io.DisplaySize.x - pad, pad), ImGuiCond_Always, ImVec2(1.0f, 0.0f));
        ImGui::SetNextWindowBgAlpha(0.55f);
        ImGuiWindowFlags flags = ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_AlwaysAutoResize |
                                 ImGuiWindowFlags_NoInputs | ImGuiWindowFlags_NoNav |
                                 ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoFocusOnAppearing;

        if (ImGui::Begin("##AetherHudArray", nullptr, flags)) {
            ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
            ImGui::TextColored(accent, "AETHER CLIENT | FPS: %.0f", io.Framerate);

            if (hasPos) {
                float x = 0, y = 0, z = 0;
                if (ClientSafeRead(xAddr, &x, 4) &&
                    ClientSafeRead(yAddr, &y, 4) &&
                    ClientSafeRead(zAddr, &z, 4)) {
                    ImGui::Text("XYZ: %.1f, %.1f, %.1f", x, y, z);
                }
            }

            for (const auto& name : active) {
                ImGui::TextColored(ImVec4(0.45f, 0.95f, 0.65f, 1.0f), "> %s", name.c_str());
            }
        }
        ImGui::End();
    }

    if ((state.flyEnabled.load() || state.airJumpEnabled.load()) && hasPos && !outLuaGuiRect.active) {
        ImGui::SetNextWindowPos(ImVec2(24.0f, 92.0f), ImGuiCond_FirstUseEver);
        ImGui::SetNextWindowBgAlpha(0.85f);
        ImGuiWindowFlags padFlags = ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_AlwaysAutoResize |
                                    ImGuiWindowFlags_NoSavedSettings;
        if (ImGui::Begin("##AetherFlyPad", nullptr, padFlags)) {
            ImVec2 wp = ImGui::GetWindowPos();
            ImVec2 ws = ImGui::GetWindowSize();
            outLuaGuiRect = {wp.x, wp.y, wp.x + ws.x, wp.y + ws.y, true};
            bool needSame = false;
            if (state.flyEnabled.load()) {
                if (ImGui::Button("Fly +1")) {
                    m_hoverY += 1.0f;
                    ClientSafeWrite(yAddr, &m_hoverY, sizeof(float));
                }
                ImGui::SameLine();
                if (ImGui::Button("Fly -1")) {
                    m_hoverY -= 1.0f;
                    ClientSafeWrite(yAddr, &m_hoverY, sizeof(float));
                }
                ImGui::SameLine();
                if (ImGui::Button("Fly OFF")) {
                    state.flyEnabled.store(false);
                    m_hasHoverY = false;
                }
                needSame = true;
            }
            if (state.airJumpEnabled.load()) {
                if (needSame) ImGui::SameLine();
                if (ImGui::Button("AirJump +")) {
                    float cy = 0.0f;
                    if (ClientSafeRead(yAddr, &cy, sizeof(float))) {
                        cy += 1.35f;
                        ClientSafeWrite(yAddr, &cy, sizeof(float));
                        m_hoverY = cy;
                        m_lastY = cy;
                    }
                }
            }
        }
        ImGui::End();
    }
}

void ClientModules::DrawMiniNumpad(float s) {
    if (m_tpPadTarget < 1 || m_tpPadTarget > 3) return;
    char* buf = m_tpXBuf;
    size_t cap = sizeof(m_tpXBuf);
    const char* lbl = "X";
    if (m_tpPadTarget == 2) { buf = m_tpYBuf; cap = sizeof(m_tpYBuf); lbl = "Y"; }
    else if (m_tpPadTarget == 3) { buf = m_tpZBuf; cap = sizeof(m_tpZBuf); lbl = "Z"; }

    float keyH = 28.0f * s;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    ImGui::PushStyleColor(ImGuiCol_Border, accent);
    ImGui::BeginChild("##ClientTpPad", ImVec2(-1.0f, keyH * 4.0f + 72.0f * s), true);
    ImGui::TextColored(accent, "> %s: %s", lbl, buf);
    float avail = ImGui::GetContentRegionAvail().x;
    float sp = ImGui::GetStyle().ItemSpacing.x;
    float keyW = std::clamp((avail - sp * 3.0f) / 4.0f, 40.0f * s, 96.0f * s);
    const char* keys[] = { "7","8","9","<", "4","5","6","C", "1","2","3","-", "0",".","OK","" };
    for (int r = 0; r < 4; ++r) {
        for (int c = 0; c < 4; ++c) {
            const char* k = keys[r * 4 + c];
            if (k[0] == '\0') continue;
            if (c > 0) ImGui::SameLine();
            ImGui::PushID(r * 10 + c);
            if (ImGui::Button(k, ImVec2(keyW, keyH))) {
                ImGui::ClearActiveID();
                size_t len = std::strlen(buf);
                if (std::strcmp(k, "OK") == 0) m_tpPadTarget = 0;
                else if (std::strcmp(k, "C") == 0) buf[0] = '\0';
                else if (std::strcmp(k, "<") == 0) { if (len > 0) buf[len - 1] = '\0'; }
                else if (len + 1 < cap) std::strcat(buf, k);
            }
            ImGui::PopID();
        }
    }
    ImGui::EndChild();
    ImGui::PopStyleColor();
}

void ClientModules::DrawClientTab(MemoryScanner* scanner) {
    bool en = MenuUI::IsEnglish();
    float s = ImGui::GetFontSize() / 24.0f;
    ImVec4 accent = ImGui::GetStyle().Colors[ImGuiCol_ButtonActive];
    ImVec4 onCol = ImVec4(0.16f, 0.65f, 0.40f, 1.0f);

    auto drawToggle = [&](const char* label, std::atomic<bool>& flag) {
        const bool wasOn = flag.load();
        if (wasOn) ImGui::PushStyleColor(ImGuiCol_Button, onCol);
        std::string text = std::string(label) + (wasOn ? ": ON" : ": OFF");
        if (ImGui::Button(text.c_str())) {
            bool nowOn = !wasOn;
            flag.store(nowOn);
            m_statusText = std::string(label) + (nowOn ? ": ON" : ": OFF");
        }
        if (wasOn) ImGui::PopStyleColor();
    };

    uintptr_t xAddr = 0, yAddr = 0, zAddr = 0;
    bool hasPos = ResolvePosAddresses(xAddr, yAddr, zAddr);

    // Client doc lap: Khong dung chung voi tab Scan/Da Luu
    if (hasPos) {
        float lx = 0, ly = 0, lz = 0;
        ClientSafeRead(xAddr, &lx, 4);
        ClientSafeRead(yAddr, &ly, 4);
        ClientSafeRead(zAddr, &lz, 4);
        ImGui::TextColored(ImVec4(0.45f, 0.95f, 0.65f, 1.0f),
                           "Player XYZ: %.1f, %.1f, %.1f (@ 0x%llX)",
                           lx, ly, lz, static_cast<unsigned long long>(yAddr));
        if (m_xyzCandidates.size() > 1) {
            ImGui::SameLine();
            if (ImGui::Button("<##PrevC")) {
                m_candIdx = (m_candIdx - 1 + static_cast<int>(m_xyzCandidates.size())) % static_cast<int>(m_xyzCandidates.size());
                m_clientYAddr = m_xyzCandidates[m_candIdx];
                s_hookedYAddr.store(m_clientYAddr);
            }
            ImGui::SameLine();
            ImGui::Text("#%d/%zu", m_candIdx + 1, m_xyzCandidates.size());
            ImGui::SameLine();
            if (ImGui::Button(">##NextC")) {
                m_candIdx = (m_candIdx + 1) % static_cast<int>(m_xyzCandidates.size());
                m_clientYAddr = m_xyzCandidates[m_candIdx];
                s_hookedYAddr.store(m_clientYAddr);
            }
        }
        ImGui::SameLine();
        if (ImGui::Button("Test +2Y")) {
            float cy = 0.0f;
            if (ClientSafeRead(yAddr, &cy, 4)) {
                cy += 2.0f;
                ClientSafeWrite(yAddr, &cy, 4);
                m_hoverY = cy;
                m_lastY = cy;
            }
        }
        ImGui::SameLine();
        if (ImGui::Button("Hủy Khóa")) {
            m_clientYAddr = 0;
            m_xyzCandidates.clear();
            m_candIdx = 0;
            s_hookedYAddr.store(0);
            g_GameState.localPlayer.store(0);
            m_statusText = "Đã hủy khóa Player XYZ";
        }
    } else {
        ImGui::TextColored(accent, en ? "Lock Player (independent of Scan):" : "Khóa Player (độc lập với Scan - nhập vị trí góc màn hình):");
        ImGui::Text("X:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(60.0f * s);
        ImGui::InputText("##QuickX", m_tpXBuf, sizeof(m_tpXBuf));
        ImGui::SameLine();
        if (ImGui::Button("123##QX")) m_tpPadTarget = (m_tpPadTarget == 1 ? 0 : 1);

        ImGui::SameLine();
        ImGui::Text("Y:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(60.0f * s);
        ImGui::InputText("##QuickY", m_tpYBuf, sizeof(m_tpYBuf));
        ImGui::SameLine();
        if (ImGui::Button("123##QY")) m_tpPadTarget = (m_tpPadTarget == 2 ? 0 : 2);

        ImGui::SameLine();
        ImGui::Text("Z:"); ImGui::SameLine();
        ImGui::SetNextItemWidth(60.0f * s);
        ImGui::InputText("##QuickZ", m_tpZBuf, sizeof(m_tpZBuf));
        ImGui::SameLine();
        if (ImGui::Button("123##QZ")) m_tpPadTarget = (m_tpPadTarget == 3 ? 0 : 3);

        ImGui::SameLine();
        if (ImGui::Button(m_isLocking.load() ? "Đang khóa..." : "Lock Player (0.2s)") && !m_isLocking.load()) {
            float tx = std::strtof(m_tpXBuf, nullptr);
            float ty = std::strtof(m_tpYBuf, nullptr);
            float tz = std::strtof(m_tpZBuf, nullptr);
            StartIndependentLockXYZ(tx, ty, tz);
        }
        if (m_tpPadTarget != 0) DrawMiniNumpad(s);
    }
    ImGui::Separator();

    const char* cats[] = { "Movement", "Combat", "Visuals", "Player/TP", "Offsets" };
    for (int i = 0; i < 5; ++i) {
        if (i > 0) ImGui::SameLine();
        const bool wasCat = (m_subCat == i);
        if (wasCat) ImGui::PushStyleColor(ImGuiCol_Button, accent);
        if (ImGui::Button(cats[i])) m_subCat = i;
        if (wasCat) ImGui::PopStyleColor();
    }
    ImGui::Separator();

    if (m_subCat == 0) {
        // MOVEMENT
        const bool wasFly = state.flyEnabled.load();
        if (wasFly) ImGui::PushStyleColor(ImGuiCol_Button, onCol);
        if (ImGui::Button(wasFly ? "Fly Hover: ON" : "Fly Hover: OFF")) {
            bool nowFly = !wasFly;
            state.flyEnabled.store(nowFly);
            ApplyFlySpeed(scanner, nowFly, state.flySpeed.load());
        }
        if (wasFly) ImGui::PopStyleColor();
        ImGui::SameLine();
        float fSpd = state.flySpeed.load();
        ImGui::SetNextItemWidth(135.0f * s);
        if (ImGui::SliderFloat("##FlySpd", &fSpd, 0.05f, 3.00f, "%.2f")) {
            state.flySpeed.store(fSpd);
            if (state.flyEnabled.load()) ApplyFlySpeed(scanner, true, fSpd);
        }

        if (wasFly && hasPos) {
            ImGui::SameLine();
            if (ImGui::Button("+1##FlyU")) {
                m_hoverY += 1.0f;
                ClientSafeWrite(yAddr, &m_hoverY, sizeof(float));
            }
            ImGui::SameLine();
            if (ImGui::Button("-1##FlyD")) {
                m_hoverY -= 1.0f;
                ClientSafeWrite(yAddr, &m_hoverY, sizeof(float));
            }
        }

        drawToggle("Speed", state.speedEnabled);
        ImGui::SameLine();
        float mSpd = state.speedMultiplier.load();
        ImGui::SetNextItemWidth(145.0f * s);
        if (ImGui::SliderFloat("##MobSpd", &mSpd, 0.50f, 5.00f, "%.2fx")) {
            state.speedMultiplier.store(mSpd);
        }

        drawToggle("HighJump", state.highJumpEnabled);
        ImGui::SameLine();
        float hj = state.highJumpPower.load();
        ImGui::SetNextItemWidth(145.0f * s);
        if (ImGui::SliderFloat("##HighJ", &hj, 1.0f, 5.0f, "%.1fx")) {
            state.highJumpPower.store(hj);
        }

        drawToggle("AirJump", state.airJumpEnabled); ImGui::SameLine();
        drawToggle("NoSlow", state.noSlowEnabled);
    } else if (m_subCat == 1) {
        // COMBAT
        drawToggle("KillAura", state.killauraEnabled);
        ImGui::SameLine();
        float kaR = state.killauraRange.load();
        ImGui::SetNextItemWidth(115.0f * s);
        if (ImGui::SliderFloat("##KaR", &kaR, 2.0f, 8.0f, "%.1fm")) state.killauraRange.store(kaR);
        ImGui::SameLine();
        int cps = state.killauraCps.load();
        ImGui::SetNextItemWidth(100.0f * s);
        if (ImGui::SliderInt("##KaCps", &cps, 1, 20, "%d CPS")) state.killauraCps.store(cps);

        drawToggle("Hitbox", state.hitboxEnabled);
        ImGui::SameLine();
        float hbW = state.hitboxWidth.load();
        ImGui::SetNextItemWidth(145.0f * s);
        if (ImGui::SliderFloat("##HbW", &hbW, 0.6f, 6.0f, "Size %.1f")) {
            state.hitboxWidth.store(hbW);
            state.hitboxHeight.store(hbW);
        }

        drawToggle("Reach", state.reachEnabled);
        ImGui::SameLine();
        float rDist = state.reachDist.load();
        ImGui::SetNextItemWidth(145.0f * s);
        if (ImGui::SliderFloat("##ReachD", &rDist, 3.0f, 8.0f, "%.1f Blk")) state.reachDist.store(rDist);

        drawToggle("AntiKB", state.antiKbEnabled); ImGui::SameLine();
        drawToggle("AutoClicker", state.autoClickerEnabled);
    } else if (m_subCat == 2) {
        // VISUALS
        drawToggle("HUD ArrayList", state.hudOverlayEnabled); ImGui::SameLine();
        drawToggle("ESP", state.espEnabled);
        drawToggle("Xray", state.xrayEnabled); ImGui::SameLine();
        drawToggle("Fullbright", state.fullbrightEnabled);
        drawToggle("Freecam", state.freecamEnabled); ImGui::SameLine();
        drawToggle("NoHurtCam", state.noHurtCamEnabled);
    } else if (m_subCat == 3) {
        // PLAYER & TELEPORT
        drawToggle("AutoOffhand", state.autoOffhandEnabled); ImGui::SameLine();
        drawToggle("NoFall", state.noFallEnabled);
        drawToggle("FastBreak", state.fastBreakEnabled); ImGui::SameLine();
        drawToggle("Scaffold", state.scaffoldEnabled);

        ImGui::Separator();
        if (ImGui::Button("Đọc XYZ hiện tại")) {
            if (hasPos) {
                float cx = 0, cy = 0, cz = 0;
                if (ClientSafeRead(xAddr, &cx, 4) &&
                    ClientSafeRead(yAddr, &cy, 4) &&
                    ClientSafeRead(zAddr, &cz, 4)) {
                    std::snprintf(m_tpXBuf, sizeof(m_tpXBuf), "%.2f", cx);
                    std::snprintf(m_tpYBuf, sizeof(m_tpYBuf), "%.2f", cy);
                    std::snprintf(m_tpZBuf, sizeof(m_tpZBuf), "%.2f", cz);
                    m_statusText = "Đã đọc tọa độ XYZ hiện tại!";
                }
            } else {
                m_statusText = "Chưa khóa Player XYZ! Hãy bấm Lock Player (0.2s) ở trên.";
            }
        }

        if (hasPos) {
            ImGui::Text("X:"); ImGui::SameLine();
            ImGui::SetNextItemWidth(68.0f * s);
            ImGui::InputText("##TpX", m_tpXBuf, sizeof(m_tpXBuf));
            ImGui::SameLine();
            if (ImGui::Button("123##TpX")) m_tpPadTarget = (m_tpPadTarget == 1 ? 0 : 1);

            ImGui::SameLine();
            ImGui::Text("Y:"); ImGui::SameLine();
            ImGui::SetNextItemWidth(68.0f * s);
            ImGui::InputText("##TpY", m_tpYBuf, sizeof(m_tpYBuf));
            ImGui::SameLine();
            if (ImGui::Button("123##TpY")) m_tpPadTarget = (m_tpPadTarget == 2 ? 0 : 2);

            ImGui::SameLine();
            ImGui::Text("Z:"); ImGui::SameLine();
            ImGui::SetNextItemWidth(68.0f * s);
            ImGui::InputText("##TpZ", m_tpZBuf, sizeof(m_tpZBuf));
            ImGui::SameLine();
            if (ImGui::Button("123##TpZ")) m_tpPadTarget = (m_tpPadTarget == 3 ? 0 : 3);

            if (m_tpPadTarget != 0) DrawMiniNumpad(s);
        }

        if (ImGui::Button(en ? "Teleport Now" : "Dịch Chuyển")) {
            float x = std::strtof(m_tpXBuf, nullptr);
            float y = std::strtof(m_tpYBuf, nullptr);
            float z = std::strtof(m_tpZBuf, nullptr);
            if (!SetModuleFromAI("tp", true, 0.0f, x, y, z, scanner)) {
                m_statusText = "Chưa khóa Player XYZ! Bấm Lock Player (0.2s) ở trên.";
            }
        }
        ImGui::SameLine();
        if (ImGui::Button("Y +5")) {
            if (hasPos) {
                float cy = 0.0f;
                if (ClientSafeRead(yAddr, &cy, 4)) {
                    cy += 5.0f;
                    ClientSafeWrite(yAddr, &cy, 4);
                    m_hoverY = cy;
                    m_lastY = cy;
                    m_statusText = "Đã bay lên Y +5!";
                }
            } else {
                m_statusText = "Chưa khóa Player XYZ!";
            }
        }
    } else {
        // OFFSETS DIAGNOSTICS & CUSTOM HOOK
        static std::vector<CachedMapRange> s_cachedMaps;
        if (s_cachedMaps.empty()) s_cachedMaps = ReadAllMapsOnce();

        ImGui::Text("SetPos Offset (ARM64):");
        ImGui::SameLine();
        ImGui::SetNextItemWidth(135.0f * s);
        ImGui::InputText("##CustomSetPos", m_customSetPosOffBuf, sizeof(m_customSetPosOffBuf));
        ImGui::SameLine();
        if (ImGui::Button("Hook SetPos")) {
            uintptr_t off = static_cast<uintptr_t>(std::strtoull(m_customSetPosOffBuf, nullptr, 16));
            InstallCustomSetPosHook(off);
        }
        ImGui::SameLine();
        if (ImGui::Button("Refresh Maps")) s_cachedMaps = ReadAllMapsOnce();

        ImGui::TextDisabled("Lưu ý: Hàm ARM64 phải chia hết cho 4 (4B OK) và nằm trong r-xp.");

        uintptr_t base = FindMcpeBaseDirect();
        if (ImGui::BeginTable("##OffsetDiag", 4,
                              ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_ScrollX | ImGuiTableFlags_SizingFixedFit,
                              ImVec2(0, 0))) {
            ImGui::TableSetupColumn("Tên Offset", ImGuiTableColumnFlags_WidthFixed, 230.0f * s);
            ImGui::TableSetupColumn("Offset", ImGuiTableColumnFlags_WidthFixed, 100.0f * s);
            ImGui::TableSetupColumn("Vùng / Căn lề", ImGuiTableColumnFlags_WidthFixed, 125.0f * s);
            ImGui::TableSetupColumn("Copy", ImGuiTableColumnFlags_WidthFixed, 55.0f * s);
            ImGui::TableHeadersRow();
            MenuUI::ApplyTouchScroll();

            for (size_t i = 0; i < sizeof(kAllOffsets) / sizeof(kAllOffsets[0]); ++i) {
                const auto& o = kAllOffsets[i];
                uintptr_t realAddr = (base != 0) ? (base + o.offset) : 0;
                const char* perms = FindPermsCached(realAddr, s_cachedMaps);
                bool aligned = ((o.offset & 3ULL) == 0);
                ImGui::TableNextRow();
                ImGui::PushID(static_cast<int>(i + 90000));
                ImGui::TableSetColumnIndex(0);
                ImGui::TextUnformatted(o.name);
                ImGui::TableSetColumnIndex(1);
                ImGui::Text("0x%08llX", static_cast<unsigned long long>(o.offset));
                ImGui::TableSetColumnIndex(2);
                if (!aligned) {
                    ImGui::TextColored(ImVec4(1.0f, 0.4f, 0.4f, 1.0f), "%s (Lệch 4B!)", perms);
                } else {
                    ImGui::TextColored(ImVec4(0.45f, 0.95f, 0.65f, 1.0f), "%s (4B OK)", perms);
                }
                ImGui::TableSetColumnIndex(3);
                if (ImGui::Button("Cp") && scanner) {
                    scanner->CopyAddress(realAddr != 0 ? realAddr : o.offset);
                    m_statusText = std::string("Đã copy ") + o.name;
                }
                ImGui::PopID();
            }
            ImGui::EndTable();
        }
    }

    ImGui::Separator();
    ImGui::TextColored(accent, "> %s", m_statusText.c_str());
}
