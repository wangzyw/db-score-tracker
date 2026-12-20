#pragma once
#include "iidx_vision.hpp"
#include "select_overlay.hpp"
#include <algorithm>
#include <cstring>

namespace iidx {

// Accessed under the frame handoff lock. Never OCR or allocate an unbounded
// backlog on OBS's callback. Hold the first badge frame until the worker takes it.
class TailCapture {
public:
    using Clock = std::chrono::steady_clock;
    TailCapture() { batch_.samples.resize(TailBatch::capacity); }
    enum Action { Ordinary, Hold, Deliver };
    void arm(uint64_t session, bool end, Clock::time_point now) {
        if (session != id_) {
            reset();
            id_ = session;
        }
        end_ |= end;
        if (session) expires_ = now + std::chrono::seconds(25);
    }
    void reset() {
        id_ = 0;
        end_ = shutter_ = active_ = delivered_ = ready_ = false;
        batch_.session = batch_.count = 0;
        batch_.shutter = false;
    }
    bool ready() const { return ready_; }
    void take(TailBatch &out) {
        ready_ = false;
        std::swap(out,batch_);
        batch_.session=batch_.count=0;
        batch_.shutter=false;
    }
    Action observe(const uint8_t *b, int stride, Clock::time_point now) {
        using namespace std::chrono;
        if (ready_) return Hold;
        if (!id_ || delivered_ || stride < 7680) return Ordinary;
        if (now >= expires_) { reset(); return Ordinary; }
        if (!active_) {
            // Brief failed-song shutters can occur well before the E marker.
            // Dark outer margins with a bright centre are a cue, not a score.
            if (!IidxStreamTracker::is_black_transition(b,stride)) {
                if (!end_) end_ = IidxStreamTracker::is_song_progress_near_end(b,stride);
                if (is_shutter(b,stride)) {
                    shutter_=true;
                    shutter_until_=now+milliseconds(750);
                }
                return Ordinary;
            }
            shutter_=shutter_ && now<=shutter_until_;
            if (!end_ && !shutter_) return Ordinary;
            active_ = true;
            batch_.session = id_;
            batch_.shutter = shutter_;
            deadline_ = now + seconds(4);
            next_ = now;
        }
        if (now < next_) return Hold;
        // Absolute 20 Hz clock; no catch-up loop on delayed callbacks.
        next_ += milliseconds(50) * (1 + duration_cast<milliseconds>(now-next_).count()/50);
        const bool black = IidxStreamTracker::is_black_transition(b,stride);
        const bool select = !black && SelectOverlayEngine::is_music_select(b,stride);
        const bool badge = !black && !select && IidxStreamTracker::match_dp_result_badge(b,stride) >= .80;
        if (!black && !select) {
            auto &pair = batch_.samples[batch_.count++ % TailBatch::capacity];
            for (int s=0; s<2; ++s) {
                const auto *src = b + OptionBand::y*stride + OptionBand::x(s)*4;
                for (int y=0; y<OptionBand::h; ++y)
                    std::memcpy(pair[s].bytes.data() + y*OptionBand::w*4,
                                src + y*stride, OptionBand::w*4);
            }
        }
        if (!badge && !select && now < deadline_) return Hold;
        ready_ = delivered_ = true;
        active_ = false;
        return Deliver;
    }
private:
    static bool is_shutter(const uint8_t *b, int stride) {
        int dark=0, bright=0;
        for (int x=96; x<1824; x+=48) {
            for (int y : {10,1068}) {
                auto p=b+y*stride+x*4;
                dark+=std::max({p[0],p[1],p[2]})<35;
            }
            auto p=b+540*stride+x*4;
            bright+=std::max({p[0],p[1],p[2]})>60;
        }
        return dark>=64 && bright>=10;
    }
    uint64_t id_=0;
    bool end_=false, shutter_=false, active_=false, delivered_=false, ready_=false;
    Clock::time_point next_{},deadline_{},expires_{},shutter_until_{};
    TailBatch batch_;
};
} // namespace iidx
