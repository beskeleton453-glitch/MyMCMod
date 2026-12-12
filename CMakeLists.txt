cmake_minimum_required(VERSION 3.18)
project(wereoverlay LANGUAGES CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(IMGUI_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/ImGui)
set(XDL_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/xdl)
set(DOBBY_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/Dobby)
set(LUA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/lua/src)
set(SOL2_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/sol2)

file(GLOB LUA_SOURCES "${LUA_DIR}/*.c")
list(REMOVE_ITEM LUA_SOURCES "${LUA_DIR}/lua.c" "${LUA_DIR}/luac.c")

add_library(lua54 STATIC ${LUA_SOURCES})
target_include_directories(lua54 PUBLIC ${LUA_DIR})
target_compile_options(lua54 PRIVATE -w -O2)

add_library(wereoverlay SHARED
    src/main.cpp
    src/Menu.cpp
    src/MemoryScanner.cpp
    src/LuaEngine.cpp
    src/Storage.cpp
    src/ClientModules.cpp
    src/AiAgent.cpp
    ${IMGUI_DIR}/imgui.cpp
    ${IMGUI_DIR}/imgui_draw.cpp
    ${IMGUI_DIR}/imgui_tables.cpp
    ${IMGUI_DIR}/imgui_widgets.cpp
    ${IMGUI_DIR}/backends/imgui_impl_android.cpp
    ${IMGUI_DIR}/backends/imgui_impl_opengl3.cpp
    ${XDL_DIR}/xdl.c
    ${XDL_DIR}/xdl_iterate.c
    ${XDL_DIR}/xdl_linker.c
    ${XDL_DIR}/xdl_lzma.c
    ${XDL_DIR}/xdl_util.c
)

target_compile_options(wereoverlay PRIVATE
    -Wno-error=format-security
    -Wno-error=c++11-narrowing
    -ffunction-sections
    -fdata-sections
    -w
)

target_include_directories(wereoverlay PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${IMGUI_DIR}
    ${IMGUI_DIR}/backends
    ${XDL_DIR}/include
    ${DOBBY_DIR}
    ${LUA_DIR}
    ${SOL2_DIR}
)

target_link_libraries(wereoverlay
    lua54
    ${DOBBY_DIR}/libdobby.a
    android
    log
    z
    m
    EGL
    GLESv3
    GLESv2
)
