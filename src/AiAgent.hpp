#pragma once

#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

class MemoryScanner;
class LuaEngine;
class ClientModules;

struct AiChatMessage {
    std::string role; // "You", "AI", "Tool", "Err"
    std::string text;
};

class AiAgent {
public:
    AiAgent() = default;
    ~AiAgent();

    AiAgent(const AiAgent&) = delete;
    AiAgent& operator=(const AiAgent&) = delete;

    void SetApiKey(const std::string& key);
    std::string GetApiKey() const;
    void SetModel(const std::string& model);
    std::string GetModel() const;
    void SetOnSaveCallback(std::function<void()> cb) { m_onSave = std::move(cb); }

    void SendPrompt(const std::string& prompt, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules);
    void FetchModelsAsync();
    void Stop();
    bool IsBusy() const { return m_busy.load(); }

    void DrawAiTab(MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules);

private:
    void WorkerLoop(uint64_t reqId, std::string userPrompt, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules);
    std::string CallGeminiHttp(const std::string& urlStr, const std::string& method, const std::string& jsonBody, int& outHttpCode);
    std::string ExecuteToolJson(const std::string& jsonStr, MemoryScanner* scanner, LuaEngine* luaEngine, ClientModules* modules);
    void PushChat(const std::string& role, const std::string& text);
    void DrawAiKeyboard(float s);

    std::atomic<uint64_t> m_reqSeq{0};
    std::atomic<bool> m_busy{false};
    std::atomic<bool> m_stopRequested{false};

    char m_apiKeyBuf[256] = "";
    int m_modelIdx = 1; // default gemini-2.5-flash
    char m_customModelBuf[128] = "gemini-2.5-flash";
    mutable std::mutex m_modelsMutex;
    std::vector<std::string> m_models;

    char m_promptBuf[1024] = "";
    int m_kbTarget = 0; // 0: off, 1: apiKey, 2: customModel, 3: prompt
    bool m_showKey = false;

    mutable std::mutex m_chatMutex;
    std::vector<AiChatMessage> m_chat;
    std::string m_statusText = "Nhap Gemini API Key de bat dau";
    std::function<void()> m_onSave;
};
