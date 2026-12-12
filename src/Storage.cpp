#include "Storage.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <sys/stat.h>

namespace Storage {

std::string GetPackageName() {
    std::ifstream f("/proc/self/cmdline", std::ios::binary);
    std::string pkg;
    if (f) {
        std::getline(f, pkg, '\0');
    }
    if (pkg.empty()) pkg = "com.mojang.minecraftpe";
    return pkg;
}

std::string GetPrimaryPath() {
    std::string pkg = GetPackageName();
    std::string dir = "/data/data/" + pkg + "/files";
    mkdir(dir.c_str(), 0755);
    return dir + "/aether_data.cfg";
}

std::string GetBackupPath() {
    return "/sdcard/Download/Aether_Backup.cfg";
}

static std::string EscapeNewlines(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (char c : s) {
        if (c == '\n') out += "\\n";
        else if (c == '\r') continue;
        else if (c == '\\') out += "\\\\";
        else out += c;
    }
    return out;
}

static std::string UnescapeNewlines(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '\\' && i + 1 < s.size()) {
            if (s[i + 1] == 'n') { out += '\n'; i++; continue; }
            if (s[i + 1] == '\\') { out += '\\'; i++; continue; }
        }
        out += s[i];
    }
    return out;
}

static bool WriteToFile(const std::string& path, const AetherPersistData& data) {
    std::ofstream out(path, std::ios::trunc);
    if (!out.is_open()) return false;

    out << "THEME2 "
        << data.theme.presetIdx << " "
        << data.theme.layoutMode << " "
        << data.theme.language << " "
        << data.theme.uiScale << " "
        << data.theme.rounding << " "
        << std::hex << data.theme.accentCol << " "
        << data.theme.bgCol << " "
        << data.theme.cardCol << std::dec << "\n";

    for (const auto& item : data.saved) {
        out << "SAVED3 "
            << std::hex << item.address << " "
            << std::dec << item.type << " "
            << std::hex << item.freezeRaw << " "
            << std::dec << (item.frozen ? 1 : 0) << " "
            << item.anchorKind << " "
            << std::hex << item.anchorBaseOffset << " "
            << std::dec << item.anchorFieldOffset << " "
            << item.sig1Off << " "
            << std::hex << item.sig1Val << " "
            << std::dec << item.sig2Off << " "
            << std::hex << item.sig2Val << " "
            << std::dec << EscapeNewlines(item.pointerPath) << "|" << EscapeNewlines(item.label) << "\n";
    }

    out << "SCRIPT " << EscapeNewlines(data.scriptText) << "\n";
    if (!data.geminiApiKey.empty()) out << "GEMINI_KEY " << EscapeNewlines(data.geminiApiKey) << "\n";
    if (!data.geminiModel.empty()) out << "GEMINI_MODEL " << EscapeNewlines(data.geminiModel) << "\n";
    return true;
}

static bool ReadFromFile(const std::string& path, AetherPersistData& outData) {
    std::ifstream in(path);
    if (!in.is_open()) return false;

    outData.saved.clear();
    std::string line;
    while (std::getline(in, line)) {
        if (line.rfind("THEME2 ", 0) == 0) {
            std::istringstream iss(line.substr(7));
            iss >> outData.theme.presetIdx
                >> outData.theme.layoutMode
                >> outData.theme.language
                >> outData.theme.uiScale
                >> outData.theme.rounding
                >> std::hex >> outData.theme.accentCol
                >> outData.theme.bgCol
                >> outData.theme.cardCol;
            outData.theme.presetIdx = std::clamp(outData.theme.presetIdx, 0, 3);
            outData.theme.layoutMode = std::clamp(outData.theme.layoutMode, 0, 2);
            outData.theme.language = std::clamp(outData.theme.language, 0, 1);
            outData.theme.uiScale = std::clamp(outData.theme.uiScale, 0.75f, 1.35f);
            outData.theme.rounding = std::clamp(outData.theme.rounding, 0.0f, 20.0f);
        } else if (line.rfind("SAVED3 ", 0) == 0) {
            std::istringstream iss(line.substr(7));
            PersistedSavedItem item;
            int frz = 0;
            iss >> std::hex >> item.address
                >> std::dec >> item.type
                >> std::hex >> item.freezeRaw
                >> std::dec >> frz
                >> item.anchorKind
                >> std::hex >> item.anchorBaseOffset
                >> std::dec >> item.anchorFieldOffset
                >> item.sig1Off
                >> std::hex >> item.sig1Val
                >> std::dec >> item.sig2Off
                >> std::hex >> item.sig2Val;
            item.frozen = (frz != 0);
            std::string rest;
            std::getline(iss, rest);
            if (!rest.empty() && rest[0] == ' ') rest.erase(0, 1);
            auto sep = rest.find('|');
            if (sep != std::string::npos) {
                item.pointerPath = UnescapeNewlines(rest.substr(0, sep));
                item.label = UnescapeNewlines(rest.substr(sep + 1));
            } else {
                item.label = UnescapeNewlines(rest);
            }
            if (item.address != 0 || item.anchorKind != 0 || !item.pointerPath.empty()) {
                outData.saved.push_back(std::move(item));
            }
        } else if (line.rfind("SAVED2 ", 0) == 0) {
            std::istringstream iss(line.substr(7));
            PersistedSavedItem item;
            int frz = 0;
            iss >> std::hex >> item.address
                >> std::dec >> item.type
                >> std::hex >> item.freezeRaw
                >> std::dec >> frz
                >> item.anchorKind
                >> std::hex >> item.anchorBaseOffset
                >> std::dec >> item.anchorFieldOffset
                >> item.sig1Off
                >> std::hex >> item.sig1Val
                >> std::dec >> item.sig2Off
                >> std::hex >> item.sig2Val;
            item.frozen = (frz != 0);
            std::string lbl;
            std::getline(iss, lbl);
            if (!lbl.empty() && lbl[0] == ' ') lbl.erase(0, 1);
            item.label = UnescapeNewlines(lbl);
            if (item.address != 0 || item.anchorKind != 0) outData.saved.push_back(std::move(item));
        } else if (line.rfind("SAVED ", 0) == 0) {
            std::istringstream iss(line.substr(6));
            PersistedSavedItem item;
            int frz = 0;
            iss >> std::hex >> item.address
                >> std::dec >> item.type
                >> std::hex >> item.freezeRaw
                >> std::dec >> frz;
            item.frozen = (frz != 0);
            std::string lbl;
            std::getline(iss, lbl);
            if (!lbl.empty() && lbl[0] == ' ') lbl.erase(0, 1);
            item.label = UnescapeNewlines(lbl);
            if (item.address != 0) outData.saved.push_back(std::move(item));
        } else if (line.rfind("GEMINI_KEY ", 0) == 0) {
            outData.geminiApiKey = UnescapeNewlines(line.substr(11));
        } else if (line.rfind("GEMINI_MODEL ", 0) == 0) {
            outData.geminiModel = UnescapeNewlines(line.substr(13));
        } else if (line.rfind("SCRIPT ", 0) == 0) {
            outData.scriptText = UnescapeNewlines(line.substr(7));
        }
    }
    return true;
}

bool SaveAll(const AetherPersistData& data) {
    bool ok1 = WriteToFile(GetPrimaryPath(), data);
    WriteToFile(GetBackupPath(), data);
    return ok1;
}

bool LoadAll(AetherPersistData& outData) {
    if (ReadFromFile(GetPrimaryPath(), outData)) return true;
    return ReadFromFile(GetBackupPath(), outData);
}

std::string ExportThemeCode(const ThemeConfig& cfg) {
    char buf[256]{};
    std::snprintf(buf, sizeof(buf),
        "layout=%d;lang=%d;scale=%.2f;round=%.1f;accent=#%08X;bg=#%08X;card=#%08X;",
        cfg.layoutMode, cfg.language, cfg.uiScale, cfg.rounding,
        cfg.accentCol, cfg.bgCol, cfg.cardCol);
    return std::string(buf);
}

bool ImportThemeCode(const std::string& code, ThemeConfig& outCfg) {
    ThemeConfig tmp = outCfg;
    tmp.presetIdx = 3;
    bool parsedAny = false;

    std::istringstream iss(code);
    std::string token;
    while (std::getline(iss, token, ';')) {
        auto eq = token.find('=');
        if (eq == std::string::npos) continue;
        std::string k = token.substr(0, eq);
        std::string v = token.substr(eq + 1);
        k.erase(std::remove_if(k.begin(), k.end(), ::isspace), k.end());
        v.erase(std::remove_if(v.begin(), v.end(), ::isspace), v.end());
        if (v.empty()) continue;

        if (k == "layout") { tmp.layoutMode = std::clamp(std::atoi(v.c_str()), 0, 2); parsedAny = true; }
        else if (k == "lang") { tmp.language = std::clamp(std::atoi(v.c_str()), 0, 1); parsedAny = true; }
        else if (k == "scale") { tmp.uiScale = std::clamp(std::strtof(v.c_str(), nullptr), 0.75f, 1.40f); parsedAny = true; }
        else if (k == "round") { tmp.rounding = std::clamp(std::strtof(v.c_str(), nullptr), 0.0f, 20.0f); parsedAny = true; }
        else if (k == "accent") {
            if (v[0] == '#') v.erase(0, 1);
            tmp.accentCol = static_cast<uint32_t>(std::strtoul(v.c_str(), nullptr, 16));
            if (v.size() <= 6) tmp.accentCol |= 0xFF000000;
            parsedAny = true;
        } else if (k == "bg") {
            if (v[0] == '#') v.erase(0, 1);
            tmp.bgCol = static_cast<uint32_t>(std::strtoul(v.c_str(), nullptr, 16));
            if (v.size() <= 6) tmp.bgCol |= 0xF2000000;
            parsedAny = true;
        } else if (k == "card") {
            if (v[0] == '#') v.erase(0, 1);
            tmp.cardCol = static_cast<uint32_t>(std::strtoul(v.c_str(), nullptr, 16));
            if (v.size() <= 6) tmp.cardCol |= 0xF5000000;
            parsedAny = true;
        }
    }

    if (parsedAny) outCfg = tmp;
    return parsedAny;
}

} // namespace Storage
