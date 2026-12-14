#include "obs_abi.h"
#include "http_client.hpp"
#include "iidx_vision.hpp"
#include "song_catalog.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

obs_module_t *g_obs_module = nullptr;

struct TrackerContext {
    obs_source_t *source = nullptr;

    // Config protected by cfg_mtx
    std::mutex cfg_mtx;
    bool enabled = true;
    std::string server_url = "https://iidx.dog";
    int user_id = 1;
    std::string api_token;
    std::string side = "AUTO";
    double interval_sec = 1.5;

    // Frame handoff (OBS render thread -> background worker thread)
    std::mutex frame_mtx;
    std::condition_variable frame_cv;
    std::vector<uint8_t> pending_bgra;
    bool has_pending_frame = false;
    std::chrono::steady_clock::time_point last_capture_ts{};

    std::atomic<bool> stop_worker{false};
    bool callback_attached = false;
    std::thread worker;
};

void raw_video_callback(void *param, struct video_data *frame) {
    auto *ctx = static_cast<TrackerContext *>(param);
    if (!ctx || !frame || !frame->data[0]) return;

    double interval = 1.5;
    {
        std::lock_guard<std::mutex> lk(ctx->cfg_mtx);
        if (!ctx->enabled) return;
        interval = std::max(0.5, ctx->interval_sec);
    }

    auto now = std::chrono::steady_clock::now();
    std::unique_lock<std::mutex> flk(ctx->frame_mtx, std::try_to_lock);
    if (!flk.owns_lock() || ctx->has_pending_frame) return;

    double elapsed = std::chrono::duration<double>(now - ctx->last_capture_ts).count();
    if (elapsed < interval) return;
    ctx->last_capture_ts = now;

    constexpr int W = 1920, H = 1080, ROW_BYTES = W * 4;
    if (ctx->pending_bgra.size() != (size_t)ROW_BYTES * H) {
        ctx->pending_bgra.resize((size_t)ROW_BYTES * H);
    }
    uint32_t ls = frame->linesize[0];
    const uint8_t *src = frame->data[0];
    uint8_t *dst = ctx->pending_bgra.data();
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
    iidx::SongCatalog catalog;
    bool catalog_loaded = false;
    std::unique_ptr<iidx::IidxStreamTracker> tracker;
    std::vector<uint8_t> work_buf;
    std::string last_logged_state;

    while (!ctx->stop_worker.load()) {
        {
            std::unique_lock<std::mutex> lk(ctx->frame_mtx);
            ctx->frame_cv.wait_for(lk, std::chrono::milliseconds(500), [&] {
                return ctx->stop_worker.load() || ctx->has_pending_frame;
            });
            if (ctx->stop_worker.load()) break;
            if (!ctx->has_pending_frame) continue;
            work_buf.swap(ctx->pending_bgra);
            ctx->has_pending_frame = false;
        }

        std::string server_url, api_token, side;
        int user_id = 1;
        {
            std::lock_guard<std::mutex> lk(ctx->cfg_mtx);
            server_url = ctx->server_url;
            api_token = ctx->api_token;
            side = ctx->side;
            user_id = ctx->user_id;
        }
        while (!server_url.empty() && server_url.back() == '/') server_url.pop_back();

        if (!catalog_loaded) {
            std::string cat_url = server_url + "/ocr/iidx_database.json";
            blog(LOG_INFO, "[IIDXDOG] Loading song catalog from %s ...", cat_url.c_str());
            auto resp = iidx::http_get(cat_url, 15);
            if (resp.status_code == 200 && catalog.load_from_json_bytes(resp.body)) {
                catalog_loaded = true;
                tracker = std::make_unique<iidx::IidxStreamTracker>(catalog);
                blog(LOG_INFO, "[IIDXDOG] Loaded %zu songs into native C++ catalog.", catalog.size());
            } else {
                blog(LOG_WARNING, "[IIDXDOG] Failed to load catalog (HTTP %d: %s)", resp.status_code, resp.error.c_str());
                continue;
            }
        }

        if (!tracker || work_buf.size() < (size_t)1920 * 1080 * 4) continue;

        auto out = tracker->process_frame(work_buf.data(), 1920, 1080, 1920 * 4, side);
        if (out.status_summary != last_logged_state && out.state != "IDLE") {
            blog(LOG_INFO, "[IIDXDOG] %s", out.status_summary.c_str());
            last_logged_state = out.status_summary;
        } else if (out.state == "IDLE") {
            last_logged_state = "IDLE";
        }

        if (out.new_score) {
            const auto &rec = *out.new_score;
            std::string endpoint = server_url + "/api/scores";
            std::string json_body = rec.to_json(user_id);
            auto resp = iidx::http_post_json(endpoint, json_body, api_token, 10);
            if (resp.status_code >= 200 && resp.status_code < 300) {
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
    return "IIDXDOG 自动推分器 (Native C++ / Apple Vision)";
}

void src_get_defaults(obs_data_t *settings) {
    obs_data_set_default_bool(settings, "enabled", true);
    obs_data_set_default_string(settings, "server_url", "https://iidx.dog");
    obs_data_set_default_int(settings, "user_id", 1);
    obs_data_set_default_string(settings, "api_token", "");
    obs_data_set_default_string(settings, "side", "AUTO");
    obs_data_set_default_double(settings, "interval_sec", 0.5);
}

obs_properties_t *src_get_properties(void *) {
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
    obs_properties_add_float(props, "interval_sec", "采样间隔 (秒)", 0.2, 5.0, 0.1);
    return props;
}

void src_update(void *data, obs_data_t *settings) {
    auto *ctx = static_cast<TrackerContext *>(data);
    if (!ctx) return;
    std::lock_guard<std::mutex> lk(ctx->cfg_mtx);
    ctx->enabled = obs_data_get_bool(settings, "enabled");
    const char *url = obs_data_get_string(settings, "server_url");
    ctx->server_url = (url && url[0]) ? url : "https://iidx.dog";
    ctx->user_id = (int)obs_data_get_int(settings, "user_id");
    const char *tok = obs_data_get_string(settings, "api_token");
    ctx->api_token = tok ? tok : "";
    const char *sd = obs_data_get_string(settings, "side");
    ctx->side = (sd && sd[0]) ? sd : "AUTO";
    ctx->interval_sec = obs_data_get_double(settings, "interval_sec");
    blog(LOG_INFO, "[IIDXDOG] Config updated: enabled=%d user_id=%d side=%s interval=%.1fs",
         ctx->enabled ? 1 : 0, ctx->user_id, ctx->side.c_str(), ctx->interval_sec);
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

struct obs_source_info g_source_info = {
    "iidx_dog_tracker_source",
    OBS_SOURCE_TYPE_INPUT,
    0,
    src_get_name,
    src_create,
    src_destroy,
    nullptr,
    nullptr,
    src_get_defaults,
    src_get_properties,
    src_update
};

} // namespace

extern "C" {

OBS_EXPORT void obs_module_set_pointer(obs_module_t *module) {
    g_obs_module = module;
}

OBS_EXPORT obs_module_t *obs_current_module(void) {
    return g_obs_module;
}

OBS_EXPORT uint32_t obs_module_ver(void) {
    return LIBOBS_API_VER;
}

OBS_EXPORT const char *obs_module_name(void) {
    return "IIDXDOG Battle Tracker";
}

OBS_EXPORT const char *obs_module_description(void) {
    return "Native C++ / Apple Vision beatmania IIDX BATTLE (DBR/DBM) auto score tracker for iidx.dog";
}

OBS_EXPORT bool obs_module_load(void) {
    obs_register_source_s(&g_source_info, sizeof(g_source_info));
    blog(LOG_INFO, "[IIDXDOG] Plugin loaded (C++17 + Apple Vision Neural Engine, zero WebSocket).");
    return true;
}

OBS_EXPORT void obs_module_unload(void) {
    blog(LOG_INFO, "[IIDXDOG] Plugin unloaded.");
}

} // extern "C"
