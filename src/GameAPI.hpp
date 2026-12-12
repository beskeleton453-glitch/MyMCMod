#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <vector>

// AETHER ENGINE - CORE OFFSETS (MCBE 1.26.52)
namespace AetherOffsets {
    // 1. Fly / Speed
    constexpr uintptr_t PlayerFlyingMoveSpeed = 0x02738462; // (Variable - Float)
    constexpr uintptr_t PlayerFlyingTravelComponent = 0x02b6e539; // (ECS Component)
    constexpr uintptr_t MobMovementFriction = 0x0265b876; // (Function)

    // 2. Teleport / Position
    constexpr uintptr_t TickLocalPlayerSetPosition = 0x02573018; // (Function)
    constexpr uintptr_t TickSetPositionDimensionChunkMove = 0x027a8703; // (Function)

    // 3. Render / ESP / Xray
    constexpr uintptr_t LevelRendererCamera_render = 0x026edc06; // (Function)
    constexpr uintptr_t LevelRendererCamera_render_vtable = 0x0278177e; // (Function)
    constexpr uintptr_t LevelRendererCamera_RenderBlockEntities = 0x02781864; // (Function)
    constexpr uintptr_t LevelBuilder_scheduleChunkBuild = 0x02451226; // (Function)
    constexpr uintptr_t LevelRendererCamera_updatePerChunkFaceSortState = 0x025c49f6; // (Function)

    // 4. Freecam (ECS Components)
    constexpr uintptr_t FreeCameraControlledComponent = 0x02f01506;

    // 5. Combat / KillAura / Hitbox
    constexpr uintptr_t ItemUseOnActorInventoryTransaction_handle = 0x023ecfba; // (Function)
    constexpr uintptr_t _tickActorUpdatePositionAndAABBSystem2 = 0x0275f401; // (Function - Hitbox)

    // 6. Auto Totem / Inventory
    constexpr uintptr_t ItemStackNetManagerServer_OffhandContainer = 0x023a17d8; // (Function)
}

namespace GameOffsets {
    constexpr uintptr_t FN_ACTOR_TICK         = 0x0;
    constexpr uintptr_t PTR_LOCAL_PLAYER      = 0x0;

    constexpr uintptr_t ACTOR_POS_X           = 0x0;
    constexpr uintptr_t ACTOR_POS_Y           = 0x4;
    constexpr uintptr_t ACTOR_POS_Z           = 0x8;
    constexpr uintptr_t ACTOR_HEALTH          = 0x0;
}

struct GamePlayer {
    uintptr_t ptr = 0;
    bool isValid() const { return ptr != 0; }
};

struct GameRuntimeState {
    std::atomic<uintptr_t> mcpeBase{0};
    std::atomic<uintptr_t> localPlayer{0};

    std::atomic<uintptr_t> offPosX{GameOffsets::ACTOR_POS_X};
    std::atomic<uintptr_t> offPosY{GameOffsets::ACTOR_POS_Y};
    std::atomic<uintptr_t> offPosZ{GameOffsets::ACTOR_POS_Z};
    std::atomic<uintptr_t> offHealth{GameOffsets::ACTOR_HEALTH};
    std::atomic<uintptr_t> offLocalPlayerPtr{GameOffsets::PTR_LOCAL_PLAYER};

    std::mutex entityMutex;
    std::vector<uintptr_t> entities;
};

extern GameRuntimeState g_GameState;
void InitGameHooks(uintptr_t mcpeBase);
