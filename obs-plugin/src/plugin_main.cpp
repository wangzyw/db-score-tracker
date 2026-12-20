#ifdef _WIN32
#define NOMINMAX
#include <obs-module.h>
#include <util/platform.h>
#include "ocr_windows.hpp"
#include "pending_score_windows.hpp"
OBS_DECLARE_MODULE()
#define IIDX_EXPORT __declspec(dllexport)
#define IIDX_OCR "Tesseract"
#define IIDX_PENDING "%LOCALAPPDATA%/iidx-dog-tracker/pending/"
#else
#include "obs_abi.h"
#include "pending_score.hpp"
#define IIDX_EXPORT OBS_EXPORT
#define IIDX_OCR "Apple Vision"
#define IIDX_PENDING "~/Library/Application Support/iidx-dog-tracker/pending/"
#endif
#include "http_client.hpp"
#include "iidx_vision.hpp"
#include "result_debug.hpp"
#include "select_overlay.hpp"
#include "select_probe.hpp"
#include "song_catalog.hpp"
#include "tail_capture.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <limits>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

#ifndef _WIN32
obs_module_t *g_obs_module = nullptr;
#endif

// One writer/session per OBS module startup, regardless of source count.
std::shared_ptr<iidx::ResultDebugWriter> g_result_debug;
std::atomic<uint64_t> g_debug_source_sequence{0};

struct TrackerContext {
    obs_source_t *source = nullptr;

    const uint64_t debug_source_id = ++g_debug_source_sequence;

    // Config protected by cfg_mtx
    std::mutex cfg_mtx;
    bool enabled = true;
    iidx::ResultDebugPreferences debug;
    std::string server_url = "https://iidx.dog";
    int user_id = 1;
    std::string api_token;
    std::string side = "AUTO";
    std::string overlay_mode = "DBR"; // "DBR", "DBM", or "OFF"
    uint64_t overlay_config_epoch = 0;
    double idle_interval_sec = 5.0;   // Low-power IDLE patrol interval (s)
    double fast_interval_sec = 0.25;  // High-speed end-of-song / DP-badge wait interval (s)
    int idle_timeout_min = 5;         // Minutes without PLAY before returning to IDLE patrol

    // Adaptive cadence driven by worker thread (read lock-free in raw_video_callback)
    std::atomic<double> active_interval_sec{5.0};
    std::atomic<bool> enabled_atomic{true};
    std::atomic<bool> overlay_enabled_atomic{true};
    std::atomic<bool> select_probe_allowed{true};

    // Frame handoff (OBS render thread -> background worker thread)
    std::mutex frame_mtx;
    std::condition_variable frame_cv;
    std::vector<uint8_t> pending_bgra;
    bool has_pending_frame = false;
    iidx::TailCapture tail;
    iidx::SelectProbe select_probe; // guarded by frame_mtx
    // One extra slot only if the last ordinary PLAY frame is still waiting.
    std::vector<uint8_t> pinned_result;
    bool has_pinned_result = false;
    std::chrono::steady_clock::time_point last_capture_ts{};

    std::atomic<bool> stop_worker{false};
    bool callback_attached = false;
    std::thread worker;
};

void raw_video_callback(void *param, struct video_data *frame) {
    auto *ctx = static_cast<TrackerContext *>(param);
    if (!ctx || !frame || !frame->data[0]) return;

    if (!ctx->enabled_atomic.load(std::memory_order_relaxed)) return;
    double interval = std::max(0.10, ctx->active_interval_sec.load(std::memory_order_relaxed));

    auto now = std::chrono::steady_clock::now();
    std::unique_lock<std::mutex> flk(ctx->frame_mtx, std::try_to_lock);
    if (!flk.owns_lock() || frame->linesize[0]<1920*4) return;
    // Observe the transition before the ordinary capture throttle / single-slot
    // queue. A delivered batch pins its exact full frame until the worker wakes.
    auto action=ctx->tail.observe(frame->data[0],frame->linesize[0],now);
    if (action==iidx::TailCapture::Hold) return;
    if (action==iidx::TailCapture::Ordinary && ctx->has_pending_frame) return;

    double elapsed = std::chrono::duration<double>(now - ctx->last_capture_ts).count();
    if (action==iidx::TailCapture::Ordinary && elapsed < interval &&
        !ctx->select_probe.matches_early(
            now, ctx->select_probe_allowed.load(std::memory_order_relaxed),
            ctx->overlay_enabled_atomic.load(std::memory_order_relaxed), [&] {
                return iidx::SelectOverlayEngine::is_music_select(frame->data[0], frame->linesize[0]);
            })) return;
    ctx->select_probe.observed(now);
    ctx->last_capture_ts = now;

    constexpr int W = 1920, H = 1080, ROW_BYTES = W * 4;
    auto &slot = ctx->has_pending_frame ? ctx->pinned_result : ctx->pending_bgra;
    if (ctx->has_pending_frame) ctx->has_pinned_result = true;
    if (slot.size() != (size_t)ROW_BYTES * H) slot.resize((size_t)ROW_BYTES * H);
    uint32_t ls = frame->linesize[0];
    const uint8_t *src = frame->data[0];
    uint8_t *dst = slot.data();
    if (ls == (uint32_t)ROW_BYTES) {
        std::memcpy(dst, src, (size_t)ROW_BYTES * H);
    } else {
        uint32_t copy_bytes = std::min<uint32_t>(ls, (uint32_t)ROW_BYTES);
        for (int y = 0; y < H; ++y) {
            std::memcpy(dst + (size_t)y * ROW_BYTES, src + (size_t)y * ls, copy_bytes);
        }
    }
    ctx->has_pending_frame = true;
    flk.unlock();
    ctx->frame_cv.notify_one();
}

void worker_loop(TrackerContext *ctx) {
#ifdef _WIN32
    // OCR engines are initialized and destroyed on this worker, never DllMain.
    char *model_dir = obs_module_file("tessdata");
    iidx::WorkerOcr ocr;
    bool ready_ocr = model_dir && ocr.start(model_dir);
    bfree(model_dir);
    if (!ready_ocr) {
        blog(LOG_ERROR, "[IIDXDOG] Missing or invalid tessdata/eng.traineddata or jpn.traineddata; recognition disabled.");
        return;
    }
#endif
    iidx::SongCatalog catalog;
    iidx::PendingStore pending;
    const auto result_debug = std::atomic_load(&g_result_debug);
    iidx::ResultDebugEpisode result_debug_episode;
    iidx::TailBatch batch;
    batch.samples.resize(iidx::TailBatch::capacity);
    iidx::TierScoreStore tier_store;
    bool catalog_loaded = false;
    bool tiers_loaded = false;
    int tiers_loaded_uid = -1;
    std::unique_ptr<iidx::IidxStreamTracker> tracker;
    std::unique_ptr<iidx::SelectOverlayEngine> select_overlay;
    std::vector<uint8_t> work_buf;
    std::string last_logged_state;
    std::string last_cadence_tag = "IDLE";
    bool has_seen_play = false;
    bool was_waiting_result = false;
    bool overlay_disabled = false;
    uint64_t seen_overlay_epoch = 0;
    auto last_play_ts = std::chrono::steady_clock::now();

    auto push_overlay_frame = [&](const std::vector<uint8_t> *bgra_ptr) {
        if (!ctx->source) return;
        if (!bgra_ptr || bgra_ptr->size() < (size_t)1920 * 1080 * 4) {
            obs_source_output_video(ctx->source, nullptr);
            return;
        }
        struct obs_source_frame f{};
        f.data[0] = const_cast<uint8_t *>(bgra_ptr->data());
        f.linesize[0] = 1920 * 4;
        f.width = 1920;
        f.height = 1080;
        f.timestamp = os_gettime_ns();
        f.format = VIDEO_FORMAT_BGRA;
        f.full_range = true;
        obs_source_output_video(ctx->source, &f);
    };

    while (!ctx->stop_worker.load()) {
        {
            std::unique_lock<std::mutex> lk(ctx->frame_mtx);
            using Clock = iidx::SelectOverlayEngine::Clock;
            auto deadline = select_overlay ? select_overlay->next_animation() : Clock::time_point::max();
            auto ready = [&] { return ctx->stop_worker.load() || ctx->has_pending_frame; };
            if (deadline == Clock::time_point::max()) ctx->frame_cv.wait_for(lk, std::chrono::milliseconds(500), ready);
            else ctx->frame_cv.wait_until(lk, deadline, ready);
            if (ctx->stop_worker.load()) break;
            if (!ctx->enabled_atomic.load()) {
                ctx->tail.reset();
                ctx->has_pinned_result = false;
                if (overlay_disabled && !ctx->has_pending_frame) continue;
                overlay_disabled = true;
                ctx->has_pending_frame = false;
                lk.unlock();
                if (select_overlay) select_overlay->reset();
                push_overlay_frame(nullptr);
                continue;
            }
            overlay_disabled = false;
            if (!ctx->has_pending_frame) {
                lk.unlock();
                // Async OBS consumes a complete frame, but only the cached lamp tiles change.
                if (select_overlay && select_overlay->advance_animation(Clock::now()))
                    push_overlay_frame(&select_overlay->overlay_bgra());
                continue;
            }
            batch.session=0;
            if (!ctx->has_pinned_result && ctx->tail.ready()) ctx->tail.take(batch);
            work_buf.swap(ctx->pending_bgra);
            ctx->has_pending_frame = ctx->has_pinned_result;
            if (ctx->has_pinned_result) {
                ctx->pending_bgra.swap(ctx->pinned_result);
                ctx->has_pinned_result = false;
            }
        }

        std::string server_url, api_token, side, overlay_mode;
        int user_id = 1;
        uint64_t overlay_epoch = 0;
        double idle_iv = 5.0, fast_iv = 0.25;
        int idle_timeout_m = 5;
        iidx::ResultDebugPreferences debug_prefs;
        {
            std::lock_guard<std::mutex> lk(ctx->cfg_mtx);
            server_url = ctx->server_url;
            api_token = ctx->api_token;
            side = ctx->side;
            overlay_mode = ctx->overlay_mode;
            overlay_epoch = ctx->overlay_config_epoch;
            user_id = ctx->user_id;
            idle_iv = std::max(1.0, ctx->idle_interval_sec);
            fast_iv = std::max(0.20, std::min(1.0, ctx->fast_interval_sec));
            idle_timeout_m = std::max(1, ctx->idle_timeout_min);
            debug_prefs = ctx->debug;
        }
        if (overlay_epoch != seen_overlay_epoch) {
            seen_overlay_epoch = overlay_epoch;
            if (select_overlay) {
                auto clear = select_overlay->process_frame(nullptr, 0, "OFF");
                if (clear.overlay_changed) push_overlay_frame(nullptr);
            }
        }
        while (!server_url.empty() && server_url.back() == '/') server_url.pop_back();

        if (!catalog_loaded) {
            std::string cat_url = server_url + "/ocr/iidx_database.json";
            blog(LOG_INFO, "[IIDXDOG] Loading song catalog from %s ...", cat_url.c_str());
            auto resp = iidx::http_get(cat_url, 15);
            if (resp.status_code == 200 && catalog.load_from_json_bytes(resp.body)) {
                catalog_loaded = true;
                tracker = std::make_unique<iidx::IidxStreamTracker>(catalog);
                select_overlay = std::make_unique<iidx::SelectOverlayEngine>(catalog, tier_store);
                blog(LOG_INFO, "[IIDXDOG] Loaded %zu songs into native C++ catalog.", catalog.size());
            } else {
                if (resp.status_code == 200) {
                    blog(LOG_WARNING, "[IIDXDOG] Catalog returned HTTP 200, but %s response bytes did not decode as a usable song catalog.",
                         std::to_string(resp.body.size()).c_str());
                } else {
                    blog(LOG_WARNING, "[IIDXDOG] Failed to load catalog (HTTP %d: %s)", resp.status_code, resp.error.c_str());
                }
                continue;
            }
        }

        if (catalog_loaded && (!tiers_loaded || tiers_loaded_uid != user_id)) {
            std::string uid_q = "?user_id=" + std::to_string(user_id);
            auto r_dbr = iidx::http_get(server_url + "/api/dbr-table" + uid_q, 15);
            auto r_dbm = iidx::http_get(server_url + "/api/dbm-table" + uid_q, 15);
            auto r_sc  = iidx::http_get(server_url + "/api/scores" + uid_q, 15);
            bool ok = false;
            if (r_dbr.status_code == 200) ok |= tier_store.load_dbr_table_json(r_dbr.body);
            if (r_dbm.status_code == 200) ok |= tier_store.load_dbm_table_json(r_dbm.body);
            if (r_sc.status_code == 200)  ok |= tier_store.load_scores_json(r_sc.body);
            if (ok) {
                // A successful first/reconfigured metadata load can complete a list
                // previously frozen while tiers were unavailable.
                if (select_overlay) {
                    auto clear = select_overlay->process_frame(nullptr, 0, "OFF");
                    if (clear.overlay_changed) push_overlay_frame(nullptr);
                }
                tiers_loaded = true;
                tiers_loaded_uid = user_id;
                blog(LOG_INFO, "[IIDXDOG] Loaded %zu chart tiers/lamps for user_id=%d.", tier_store.size(), user_id);
            }
        }

        if (!tracker || work_buf.size() < (size_t)1920 * 1080 * 4) continue;

        // Fast-path Music Select check BEFORE PLAY detection so background petals never false-trigger PLAY,
        // EXCEPT while waiting for post-PLAY fallback (so fast-skipping straight to Select still flushes fallback!)
        if (batch.session) tracker->accept_tail(batch,side);
        bool is_select_frame = (select_overlay && iidx::SelectOverlayEngine::is_music_select(work_buf.data(), 1920 * 4));
        if (is_select_frame) tracker->note_music_select_boundary();
        iidx::FrameOutcome out;
        if (is_select_frame && !was_waiting_result) {
            out.state = "IDLE";
            out.status_summary = "SELECT";
        } else {
            out = tracker->process_frame(work_buf.data(), 1920, 1080, 1920 * 4, side, !is_select_frame);
        }
        was_waiting_result = (out.state == "PLAY" || out.waiting_result);
        if (out.state == "PLAY") {
            result_debug_episode.play(tracker->session_id());
        } else if (out.state == "RESULT") {
            const auto *evidence = iidx::result_debug_choice(debug_prefs, out);
            result_debug_episode.result(std::chrono::steady_clock::now(), evidence != nullptr, [&] {
                if (!result_debug) return false;
                auto tier = debug_prefs.difficulty_overlay
                    ? iidx::result_debug_tier_label(tier_store, *evidence) : std::string{};
                return result_debug->capture(ctx->debug_source_id, work_buf, *evidence, std::move(tier));
            });
        }
        {
            std::lock_guard<std::mutex> guard(ctx->frame_mtx);
            if (!ctx->tail.ready()) {
                if (out.state=="PLAY") ctx->tail.arm(tracker->session_id(),out.song_near_end,
                                                       std::chrono::steady_clock::now());
                else if (!tracker->session_id() || out.state=="RESULT") ctx->tail.reset();
            }
        }

        // Music Select Overlay (only active outside PLAY / RESULT, hides immediately on scroll)
        bool in_select_overlay = false;
        bool acquiring_select = false;
        if (select_overlay) {
            if (out.state == "IDLE" && !out.waiting_result && overlay_mode != "OFF") {
                auto sr = select_overlay->process_frame(work_buf.data(), 1920 * 4, overlay_mode);
                in_select_overlay = sr.in_select;
                acquiring_select = sr.acquiring;
                if (sr.overlay_changed) {
                    if (sr.overlay_visible) {
                        select_overlay->advance_animation(iidx::SelectOverlayEngine::Clock::now());
                        push_overlay_frame(&select_overlay->overlay_bgra());
                    } else {
                        push_overlay_frame(nullptr);
                    }
                }
            } else {
                // Ensure overlay is hidden during PLAY, RESULT, WAIT_RESULT, or OFF
                auto sr = select_overlay->process_frame(work_buf.data(), 1920 * 4, "OFF");
                if (sr.overlay_changed) {
                    push_overlay_frame(nullptr);
                }
            }
        }

        // Adaptive cadence:
        //   SELECT (0.20s for instant scroll-hide) | FAST_END / WAIT_RESULT (0.25s) | PLAY (1.5s) | ACTIVE (2.0s) | IDLE (5.0s)
        auto now_ts = std::chrono::steady_clock::now();
        double next_iv = idle_iv;
        std::string cadence_tag = "IDLE";
        if (out.state == "PLAY") {
            has_seen_play = true;
            last_play_ts = now_ts;
            if (out.song_near_end) {
                next_iv = fast_iv;
                cadence_tag = "FAST_END";
            } else {
                next_iv = 1.5;
                cadence_tag = "PLAY";
            }
        } else if (out.waiting_result) {
            next_iv = fast_iv;
            cadence_tag = "WAIT_RESULT";
        } else if (in_select_overlay) {
            // At most eight stationary acquisition ticks at 10Hz.
            // Single pending full frame as before; locked/moving pages,
            // PLAY, and RESULT keep their original background budgets.
            next_iv = acquiring_select ? 0.10 : 0.20;
            cadence_tag = acquiring_select ? "SELECT_SCAN" : "SELECT";
        } else {
            double since_play = has_seen_play
                ? std::chrono::duration<double>(now_ts - last_play_ts).count()
                : 1e9;
            if (since_play < (double)idle_timeout_m * 60.0) {
                next_iv = 2.0;
                cadence_tag = "ACTIVE";
            } else {
                next_iv = idle_iv;
                cadence_tag = "IDLE";
            }
        }
        // Short SELECT reacquisition must not advance PLAY, tail/RESULT, or
        // ordinary blank-screen steps of the scoring state machine.
        ctx->select_probe_allowed.store(out.state == "IDLE" && !out.waiting_result,
                                        std::memory_order_relaxed);
        ctx->active_interval_sec.store(next_iv, std::memory_order_relaxed);
        if (cadence_tag != last_cadence_tag) {
            blog(LOG_INFO, "[IIDXDOG] Cadence -> %s (%.2fs)", cadence_tag.c_str(), next_iv);
            last_cadence_tag = cadence_tag;
        }

        if (out.status_summary != last_logged_state && out.state != "IDLE") {
            blog(LOG_INFO, "[IIDXDOG] %s", out.status_summary.c_str());
            last_logged_state = out.status_summary;
        } else if (out.state == "IDLE") {
            last_logged_state = "IDLE";
        }

        if (out.new_score) {
            const auto &rec = *out.new_score;
            if (rec.needs_review()) {
                bool saved=pending.save(user_id,rec);
                blog(saved ? LOG_INFO : LOG_ERROR,
                     "[IIDXDOG] %s %s EX %d: %s %s (no upload)",
                     rec.battle_type.c_str(),rec.title.c_str(),rec.score,saved ? "saved for review in" : "could not save in", IIDX_PENDING);
                continue;
            }
            tier_store.update_live_score(rec.song_key, rec.difficulty, rec.battle_type, rec.true_lamp);
            std::string endpoint = server_url + "/api/scores";
            std::string json_body = rec.to_json(user_id);
            auto resp = iidx::http_post_json(endpoint, json_body, api_token, 10);
            if (resp.status_code >= 200 && resp.status_code < 300) {
                pending.resolved(user_id,rec);
                blog(LOG_INFO, "[IIDXDOG] Pushed score: %s (%s) %s EX %d %s [HTTP %d]",
                     rec.title.c_str(), rec.difficulty.c_str(), rec.battle_type.c_str(),
                     rec.score, rec.true_lamp.c_str(), resp.status_code);
            } else {
                blog(LOG_ERROR, "[IIDXDOG] Push failed for %s [HTTP %d]: %s %s",
                     rec.title.c_str(), resp.status_code, resp.error.c_str(), resp.body.c_str());
            }
        }
    }
}

const char *src_get_name(void *) {
    return "IIDXDOG 自动推分器 (Native C++ / " IIDX_OCR ")";
}

void src_get_defaults(obs_data_t *settings) {
    obs_data_set_default_bool(settings, "enabled", true);
    obs_data_set_default_string(settings, "server_url", "https://iidx.dog");
    obs_data_set_default_int(settings, "user_id", 1);
    obs_data_set_default_string(settings, "api_token", "");
    obs_data_set_default_string(settings, "side", "AUTO");
    obs_data_set_default_string(settings, "overlay_mode", "DBR");
    obs_data_set_default_double(settings, "idle_interval_sec", 5.0);
    obs_data_set_default_double(settings, "fast_interval_sec", 0.25);
    obs_data_set_default_int(settings, "idle_timeout_min", 5);
    obs_data_set_default_bool(settings, "debug_mode", true);
    obs_data_set_default_int(settings, "debug_session_retain", iidx::ResultDebugWriter::default_session_limit);
    obs_data_set_default_bool(settings, "debug_difficulty_overlay", true);
    obs_data_set_default_bool(settings, "debug_successful_recognition", false);
}

void set_debug_children_visible(obs_properties_t *props, bool visible) {
    for (const char *name : {"debug_session_retain", "debug_difficulty_overlay",
                             "debug_successful_recognition"})
        if (auto *p = obs_properties_get(props, name)) obs_property_set_visible(p, visible);
}

bool on_debug_mode_modified(obs_properties_t *props, obs_property_t *, obs_data_t *settings) {
    set_debug_children_visible(props, obs_data_get_bool(settings, "debug_mode"));
    return true;
}

obs_properties_t *src_get_properties(void *data) {
    obs_properties_t *props = obs_properties_create();
    obs_properties_add_bool(props, "enabled", "启用自动识别与推分");
    obs_properties_add_text(props, "server_url", "服务器地址", OBS_TEXT_DEFAULT);
    obs_properties_add_int(props, "user_id", "User ID", 1, 999999, 1);
    obs_properties_add_text(props, "api_token", "个人 API Token", OBS_TEXT_PASSWORD);
    obs_property_t *side_list = obs_properties_add_list(
        props, "side", "玩家侧", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_STRING);
    obs_property_list_add_string(side_list, "自动检测 (1P / 2P)", "AUTO");
    obs_property_list_add_string(side_list, "2P (右侧)", "2P");
    obs_property_list_add_string(side_list, "1P (左侧)", "1P");
    obs_property_t *ov_list = obs_properties_add_list(
        props, "overlay_mode", "选曲叠加层 (灯 + 表内难度)", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_STRING);
    obs_property_list_add_string(ov_list, "显示 DBR 灯 + 评级", "DBR");
    obs_property_list_add_string(ov_list, "显示 DBM 灯 + 评级", "DBM");
    obs_property_list_add_string(ov_list, "关闭选曲叠加层", "OFF");
    obs_properties_add_float(props, "idle_interval_sec", "待机巡检间隔 (秒)", 1.0, 15.0, 0.5);
    obs_properties_add_float(props, "fast_interval_sec", "曲末/结算高速间隔 (秒)", 0.20, 1.0, 0.05);
    obs_properties_add_int(props, "idle_timeout_min", "无游玩退回待机超时 (分钟)", 1, 30, 1);
    auto *debug = obs_properties_add_bool(props, "debug_mode", "Debug Mode");
    obs_property_set_long_description(debug, "Screenshot on failed recognition");
    auto *retain = obs_properties_add_int(props, "debug_session_retain", "Session Retain",
        std::numeric_limits<int>::min(), std::numeric_limits<int>::max(), 1);
    obs_property_set_long_description(retain,
        "Number of whole plugin startup-to-stop sessions to keep, including sessions with no screenshots. "
        "0 or negative: never clean up. Cleanup runs on plugin shutdown.");
    auto *tier = obs_properties_add_bool(props, "debug_difficulty_overlay", "Add Difficulty Overlay");
    obs_property_set_long_description(tier,
        "Add the known chart tier next to the title on saved screenshots only.");
    auto *ok = obs_properties_add_bool(props, "debug_successful_recognition", "Screenshot on Successful Recognition");
    obs_property_set_long_description(ok,
        "Also save a recognized result before upload; earlier failed evidence for the same play is kept instead.");
    obs_property_set_modified_callback(debug, on_debug_mode_modified);
    if (auto *ctx = static_cast<TrackerContext *>(data)) {
        std::lock_guard<std::mutex> lock(ctx->cfg_mtx);
        set_debug_children_visible(props, ctx->debug.enabled);
    }
    return props;
}

void src_update(void *data, obs_data_t *settings) {
    auto *ctx = static_cast<TrackerContext *>(data);
    if (!ctx) return;
    std::lock_guard<std::mutex> lk(ctx->cfg_mtx);
    ctx->debug.enabled = obs_data_get_bool(settings, "debug_mode");
    const auto retain = obs_data_get_int(settings, "debug_session_retain");
    ctx->debug.retain = static_cast<int>(std::clamp<long long>(retain,
        std::numeric_limits<int>::min(), std::numeric_limits<int>::max()));
    ctx->debug.difficulty_overlay = obs_data_get_bool(settings, "debug_difficulty_overlay");
    ctx->debug.successful = obs_data_get_bool(settings, "debug_successful_recognition");
    if (const auto writer = std::atomic_load(&g_result_debug))
        writer->update_source(ctx->debug_source_id, ctx->debug);
    const auto old_mode = ctx->overlay_mode;
    const auto old_user = ctx->user_id;
    const auto old_url = ctx->server_url;
    const auto old_enabled = ctx->enabled;
    ctx->enabled = obs_data_get_bool(settings, "enabled");
    ctx->enabled_atomic.store(ctx->enabled, std::memory_order_relaxed);
    const char *url = obs_data_get_string(settings, "server_url");
    ctx->server_url = (url && url[0]) ? url : "https://iidx.dog";
    ctx->user_id = (int)obs_data_get_int(settings, "user_id");
    const char *tok = obs_data_get_string(settings, "api_token");
    ctx->api_token = tok ? tok : "";
    const char *sd = obs_data_get_string(settings, "side");
    ctx->side = (sd && sd[0]) ? sd : "AUTO";
    const char *ov = obs_data_get_string(settings, "overlay_mode");
    ctx->overlay_mode = (ov && ov[0]) ? ov : "DBR";
    ctx->overlay_enabled_atomic.store(ctx->overlay_mode != "OFF", std::memory_order_relaxed);
    if (old_mode != ctx->overlay_mode || old_user != ctx->user_id ||
        old_url != ctx->server_url || old_enabled != ctx->enabled)
        ++ctx->overlay_config_epoch;
    double idle_iv = obs_data_get_double(settings, "idle_interval_sec");
    double fast_iv = obs_data_get_double(settings, "fast_interval_sec");
    int to_min = (int)obs_data_get_int(settings, "idle_timeout_min");
    ctx->idle_interval_sec = (idle_iv >= 1.0) ? idle_iv : 5.0;
    ctx->fast_interval_sec = (fast_iv >= 0.20) ? fast_iv : 0.25;
    ctx->idle_timeout_min = (to_min >= 1) ? to_min : 5;
    blog(LOG_INFO, "[IIDXDOG] Config updated: enabled=%d user_id=%d side=%s overlay=%s idle=%.1fs fast=%.2fs timeout=%dm",
         ctx->enabled ? 1 : 0, ctx->user_id, ctx->side.c_str(), ctx->overlay_mode.c_str(),
         ctx->idle_interval_sec, ctx->fast_interval_sec, ctx->idle_timeout_min);
}

void *src_create(obs_data_t *settings, obs_source_t *source) {
    auto *ctx = new TrackerContext();
    ctx->source = source;
    src_update(ctx, settings);

    ctx->worker = std::thread(worker_loop, ctx);

    struct video_scale_info conv{};
    conv.format = VIDEO_FORMAT_BGRA;
    conv.width = 1920;
    conv.height = 1080;
    conv.range = VIDEO_RANGE_FULL;
    conv.colorspace = VIDEO_CS_SRGB;
    obs_add_raw_video_callback(&conv, raw_video_callback, ctx);
    ctx->callback_attached = true;

    blog(LOG_INFO, "[IIDXDOG] Native C++ tracker source created and attached to 1920x1080 BGRA video tap.");
    return ctx;
}

void src_destroy(void *data) {
    auto *ctx = static_cast<TrackerContext *>(data);
    if (!ctx) return;
    if (ctx->callback_attached) {
        obs_remove_raw_video_callback(raw_video_callback, ctx);
        ctx->callback_attached = false;
    }
    ctx->stop_worker.store(true);
    ctx->frame_cv.notify_all();
    if (ctx->worker.joinable()) ctx->worker.join();
    delete ctx;
    blog(LOG_INFO, "[IIDXDOG] Native C++ tracker source destroyed.");
}

uint32_t src_get_width(void *) { return 1920; }
uint32_t src_get_height(void *) { return 1080; }

struct obs_source_info g_source_info = {
    "iidx_dog_tracker_source",
    OBS_SOURCE_TYPE_INPUT,
    OBS_SOURCE_ASYNC_VIDEO,
    src_get_name,
    src_create,
    src_destroy,
    src_get_width,
    src_get_height,
    src_get_defaults,
    src_get_properties,
    src_update
};

} // namespace

extern "C" {

#ifndef _WIN32
OBS_EXPORT void obs_module_set_pointer(obs_module_t *module) {
    g_obs_module = module;
}

OBS_EXPORT obs_module_t *obs_current_module(void) {
    return g_obs_module;
}

OBS_EXPORT uint32_t obs_module_ver(void) {
    return LIBOBS_API_VER;
}

#endif

IIDX_EXPORT const char *obs_module_name(void) {
    return "IIDXDOG Battle Tracker";
}

IIDX_EXPORT const char *obs_module_description(void) {
    return "Native C++ / " IIDX_OCR " beatmania IIDX BATTLE (DBR/DBM) auto score tracker for iidx.dog";
}

IIDX_EXPORT bool obs_module_load(void) {
    try {
        auto writer = std::make_shared<iidx::ResultDebugWriter>(
            iidx::result_debug_root(), [](bool ok, const std::string &message) {
                blog(ok ? LOG_INFO : LOG_WARNING, "[IIDXDOG] RESULT debug %s: %s",
                     ok ? "saved for local review" : "could not save", message.c_str());
            });
        std::atomic_store(&g_result_debug, std::move(writer));
    } catch (const std::exception &e) {
        blog(LOG_WARNING, "[IIDXDOG] RESULT debug could not start: %s", e.what());
    }
    obs_register_source_s(&g_source_info, sizeof(g_source_info));
#ifdef _WIN32
    blog(LOG_INFO, "[IIDXDOG] Plugin loaded (C++17 + Tesseract, Windows x64).");
#else
    blog(LOG_INFO, "[IIDXDOG] Plugin loaded (C++17 + Apple Vision Neural Engine, zero WebSocket).");
#endif
    return true;
}

IIDX_EXPORT void obs_module_unload(void) {
    auto writer = std::atomic_exchange(&g_result_debug, std::shared_ptr<iidx::ResultDebugWriter>{});
    if (writer) writer->stop();
    blog(LOG_INFO, "[IIDXDOG] Plugin unloaded.");
}

} // extern "C"
