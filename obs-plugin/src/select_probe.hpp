#pragma once
#include <chrono>

namespace iidx {
// Positive-only lookahead in the raw callback. A failed visual check does not
// capture a frame or affect the ordinary tracker cadence.
class SelectProbe {
public:
    using Clock = std::chrono::steady_clock;
    static constexpr auto cadence = std::chrono::milliseconds(200);

    void observed(Clock::time_point now) { last_ = now; sampled_ = true; }

    template <class Check>
    bool matches_early(Clock::time_point now, bool idle_or_active,
                       bool overlay_enabled, Check check) {
        if (!idle_or_active || !overlay_enabled || (sampled_ && now - last_ < cadence)) return false;
        observed(now);
        return check();
    }
private:
    Clock::time_point last_{};
    bool sampled_ = false;
};
}
