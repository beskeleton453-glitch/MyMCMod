#pragma once

struct ClientConfig {
    bool menuOpen = true;
};

struct PlayerTelemetry {
    const char* hookStatus = "INIT";
    int touchCount = 0;
};

struct HitRect {
    float x1 = 0.0f, y1 = 0.0f, x2 = 0.0f, y2 = 0.0f;
    bool active = false;

    bool Contains(float x, float y) const {
        return active && x >= x1 && x <= x2 && y >= y1 && y <= y2;
    }
};
