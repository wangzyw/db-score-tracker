#pragma once

#include "iidx_vision.hpp"
#include "select_overlay.hpp"
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <chrono>
#include <cstdint>
#include <stdexcept>
#include <cstdlib>
#include <ctime>
#include <climits>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iomanip>
#include <mutex>
#include <unordered_map>
#include <sstream>
#include <string_view>
#include <thread>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#endif

namespace iidx {
namespace fs = std::filesystem;

// This folder is separate from PendingStore: none of its records are
// suitable for automatic upload. Only this writer's own bundles rotate.
inline fs::path result_debug_root() {
#ifdef _WIN32
    if (const auto *p = _wgetenv(L"LOCALAPPDATA")) return fs::path(p) / "iidx-dog-tracker" / "debug" / "results";
#else
    if (const auto *p = std::getenv("HOME")) return fs::path(p) / "Library" / "Application Support" / "iidx-dog-tracker" / "debug" / "results";
#endif
    return {};
}

struct ResultDebugPreferences {
    bool enabled = true;
    int retain = 5;
    bool difficulty_overlay = true;
    bool successful = false;
};

inline std::string result_debug_tier_label(const TierScoreStore &tiers, const ResultEvidence &e) {
    if (e.title.empty() || e.song_key.empty() || e.difficulty.empty() ||
        (e.mode != "DBR" && e.mode != "DBM")) return {};
    const auto *m = tiers.find(e.song_key, e.difficulty);
    if (!m) return {};
    const auto &label = e.mode == "DBM" ? m->dbm_tier : m->dbr_tier;
    if (label.empty() || label == "未划分" || label == "未劃分") return {};
    return e.mode + " · " + label;
}

inline const ResultEvidence *result_debug_choice(const ResultDebugPreferences &prefs,
                                                  const FrameOutcome &out) {
    if (!prefs.enabled || out.state != "RESULT") return nullptr;
    // Do not overwrite a failed/partial picture with a later accepted score.
    // If both statuses are present on a frame, the original suspect evidence wins.
    if (out.debug_result) return &*out.debug_result;
    if (prefs.successful && out.accepted_result) return &*out.accepted_result;
    return nullptr;
}

// Tracks the result episode independently of the on-disk OBS startup session.
class ResultDebugEpisode {
public:
    using Clock = std::chrono::steady_clock;
    void play(uint64_t play_session) {
        if (play_session == play_session_) return;
        play_session_ = play_session;
        saved_ = false;
    }
    template<class Save>
    void result(Clock::time_point now, bool suspect, Save save) {
        if (previous_result_ != Clock::time_point::min() &&
            now - previous_result_ > std::chrono::seconds(25)) saved_ = false;
        previous_result_ = now;
        if (suspect && !saved_) saved_ = save();
    }
private:
    uint64_t play_session_ = 0;
    bool saved_ = false;
    Clock::time_point previous_result_ = Clock::time_point::min();
};

class ResultDebugWriter {
public:
    using Time = std::chrono::system_clock::time_point;
    using Reporter = std::function<void(bool, const std::string &)>;
    static constexpr int width = 1920, height = 1080;
    static constexpr size_t nbytes = width * height * 4;
    static constexpr int default_session_limit = 5;
    using SourceId = uint64_t;

    explicit ResultDebugWriter(fs::path root, Reporter report = {})
        : root_(std::move(root)), report_(std::move(report)) {
        if (!root_.empty()) thread_ = std::thread([this] { drain(); });
    }

    void update_source(SourceId source, const ResultDebugPreferences &prefs) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (stopping_) return;
        sources_[source] = prefs;
        // Keep everything once any enabled source in this run opted out.
        if (prefs.enabled && prefs.retain <= 0) never_prune_ = true;
    }

    // All file IO stays on the writer thread. Recheck the current source
    // settings under the queue lock in case they changed during recognition.
    bool capture(SourceId source, const std::vector<uint8_t> &bgra,
                 const ResultEvidence &info, std::string tier = {}) {
        if (root_.empty() || bgra.size() != nbytes) return false;
        std::lock_guard<std::mutex> lock(mutex_);
        const auto it = sources_.find(source);
        if (stopping_ || it == sources_.end() || !it->second.enabled ||
            (info.reason == "recognition_accepted" && !it->second.successful)) return false;
        if (!it->second.difficulty_overlay) tier.clear();
        // Multiple sources observe the same program output. Fold exact shared
        // frame duplicates (same semantics/settings) for a short period.
        const auto now = std::chrono::steady_clock::now();
        uint64_t hash = 14695981039346656037ull;
        for (size_t i=0;i<bgra.size();i+=53) {
            hash ^= bgra[i]; hash *= 1099511628211ull;
        }
        const std::string key = info.reason + ":" + info.side + ":" +
            info.song_key + ":" + std::to_string(info.raw.ex) + ":" + tier;
        recent_.erase(std::remove_if(recent_.begin(),recent_.end(),[&](const auto &r) {
            return now-r.at > std::chrono::seconds(3);
        }), recent_.end());
        for (const auto &r : recent_)
            if (r.source != source && r.key == key && r.hash == hash) return true;
        recent_.push_back({source, key, hash, now});
        queue_.push_back({bgra, info, std::move(tier), std::chrono::system_clock::now()});
        cv_.notify_one();
        return true;
    }

    ~ResultDebugWriter() { stop(); }

    // Module shutdown drains all pending captures before OBS unloads us.
    void stop() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stopping_ = true;
        }
        cv_.notify_one();
        if (thread_.joinable()) thread_.join();
    }

    // 32-bit top-down BMP: lossless BGRA at the exact tracker input
    // resolution. The frame is not painted on, cropped, or recompressed.
    static void write_bmp(std::ostream &f, const std::vector<uint8_t> &bgra) {
        auto le = [&](uint32_t x, int bytes) {
            for (int i = 0; i < bytes; ++i) f.put(char((x >> (8*i)) & 255u));
        };
        f.write("BM", 2); le(uint32_t(nbytes + 54), 4); le(0, 4); le(54, 4);
        le(40, 4); le(width, 4); le(static_cast<uint32_t>(-height), 4);
        le(1, 2); le(32, 2); le(0, 4); le(uint32_t(nbytes), 4);
        for (int i = 0; i < 4; ++i) le(0, 4);
        f.write(reinterpret_cast<const char*>(bgra.data()), static_cast<std::streamsize>(bgra.size()));
    }

private:
    struct Job {
        std::vector<uint8_t> bgra;
        ResultEvidence info;
        std::string tier;
        Time time;
    };
    fs::path root_;
    Reporter report_;
    std::mutex mutex_;
    std::condition_variable cv_;
    std::deque<Job> queue_;
    std::unordered_map<SourceId, ResultDebugPreferences> sources_;
    struct RecentFrame { SourceId source; std::string key; uint64_t hash; std::chrono::steady_clock::time_point at; };
    std::vector<RecentFrame> recent_;
    bool never_prune_ = false;
    bool stopping_ = false;
    std::thread thread_;
    inline static std::mutex directory_mutex_;
    inline static std::atomic<uint64_t> sequence_{0};

    struct BadgePatch {
        int x=0,y=0,w=0,h=0;
        std::vector<uint8_t> original;
    };
    static BadgePatch add_badge(Job &job) {
        if (job.tier.empty()) return {};
        BadgePatch p;
        p.w = 154; p.h = 31;
        p.x = (job.info.side == "1P" ? 1035 : 790) - p.w;
        p.y = 999; // alongside the song/artist block, never over judge fields
        std::vector<uint8_t> pixels(size_t(p.w)*p.h*4,0);
        if (!rasterize_result_badge(pixels,p.w,p.h,job.tier,job.info.mode=="DBM")) return {};
        p.original.resize(pixels.size());
        for (int y=0;y<p.h;++y) {
            auto *dst=job.bgra.data()+4*(size_t(p.y+y)*width+p.x);
            const auto *src=pixels.data()+4*size_t(y)*p.w;
            std::copy_n(dst,4*p.w,p.original.data()+4*size_t(y)*p.w);
            for (int x=0;x<p.w;++x,dst+=4,src+=4) {
                const unsigned a=src[3];
                if (!a) continue;
                for (int c=0;c<3;++c) dst[c]=uint8_t(src[c]+(dst[c]*(255-a)+127)/255);
                dst[3]=uint8_t(a+(dst[3]*(255-a)+127)/255);
            }
        }
        return p;
    }

    static void write_metadata(std::ostream &f, const Job &job, const BadgePatch &patch, const std::string &stem) {
        const auto &e = job.info;
        auto stamp = std::chrono::system_clock::to_time_t(job.time);
        std::tm utc{};
#ifdef _WIN32
        gmtime_s(&utc, &stamp);
#else
        gmtime_r(&stamp, &utc);
#endif
        auto str = [&](const char *key, const std::string &value) {
            f << "  \"" << key << "\": ";
            if (value.empty()) f << "null";
            else f << '"' << json_escape(value) << '"';
            f << ",\n";
        };
        f << "{\n  \"schema\": 1,\n  \"captured_at_utc\": \""
          << std::put_time(&utc, "%Y-%m-%dT%H:%M:%SZ") << "\",\n";
        str("status", e.reason == "recognition_accepted" ? "recognized" : "manual_review");
        str("image", stem + ".bmp");
        str("reason", e.reason); str("side", e.side); str("title", e.title);
        str("difficulty", e.difficulty); str("mode", e.mode); str("song_key", e.song_key);
        str("difficulty_provenance", e.difficulty_provenance);
        f << "  \"independently_read_notes\": ";
        if (e.independently_read_notes>0) f << e.independently_read_notes;
        else f << "null";
        f << ",\n";
        if (!patch.original.empty()) {
            str("tier_badge", job.tier);
            f << "  \"original_badge_pixels\": {\"file\": \"" << stem << ".bgra\", \"x\": "
              << patch.x << ", \"y\": " << patch.y << ", \"width\": " << patch.w
              << ", \"height\": " << patch.h << "},\n";
        }
        f << "  \"dp_badge_percent\": " << e.badge_percent
          << ",\n  \"transient_session_id\": " << e.session
          << ",\n  \"raw_readings\": {";
        const char *fields[] = {"ex","pgreat","great","good","bad","poor","combo_break","fast","slow"};
        int values[] = {e.raw.ex,e.raw.pg,e.raw.gr,e.raw.gd,e.raw.bd,e.raw.pr,e.raw.cb,e.raw.fast,e.raw.slow};
        for (int i=0; i<9; ++i) {
            if (i) f << ", ";
            f << '"' << fields[i] << "\": ";
            if (values[i] >= 0) f << values[i];
            else f << "null";
        }
        f << "},\n  \"rejected_digit_rows\": [";
        bool comma = false;
        for (int i=0; i<6; ++i) if (e.rejected_rows & (1u << i)) {
            if (comma) f << ", ";
            f << '"' << fields[i] << '"';
            comma = true;
        }
        f << "]\n}\n";
    }

    // A process-level lock, held for the entire run (also released on crash).
    // The file remains, so another OBS instance can distinguish an old run
    // from a session it must never prune while that other instance writes.
    class SessionLock {
    public:
        SessionLock() = default;
        SessionLock(const SessionLock &) = delete;
        SessionLock &operator=(const SessionLock &) = delete;
        bool acquire(const fs::path &path, bool create) {
#ifdef _WIN32
            handle_ = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE,
                                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                  nullptr, create ? OPEN_ALWAYS : OPEN_EXISTING,
                                  FILE_ATTRIBUTE_NORMAL, nullptr);
            if (handle_ == INVALID_HANDLE_VALUE) return false;
            OVERLAPPED at_start{};
            return LockFileEx(handle_, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                              0, 1, 0, &at_start) != 0;
#else
            fd_ = open(path.c_str(), O_RDWR | O_NOFOLLOW | (create ? O_CREAT : 0), 0600);
            return fd_ >= 0 && flock(fd_, LOCK_EX | LOCK_NB) == 0;
#endif
        }
        ~SessionLock() {
#ifdef _WIN32
            if (handle_ != INVALID_HANDLE_VALUE) CloseHandle(handle_);
#else
            if (fd_ >= 0) close(fd_);
#endif
        }
    private:
#ifdef _WIN32
        HANDLE handle_ = INVALID_HANDLE_VALUE;
#else
        int fd_ = -1;
#endif
    };

    fs::path session_;
    static bool regular_file(const fs::path &p) {
        return fs::is_regular_file(fs::symlink_status(p));
    }

    static bool owned_session(const fs::directory_entry &entry) {
        if (!fs::is_directory(entry.symlink_status())) return false;
        const auto name = entry.path().filename().string();
        // session-<20 digits UTC nanoseconds>-<10 digits process-local nonce>
        if (name.size() != 39 || name.compare(0, 8, "session-") != 0 || name[28] != '-')
            return false;
        auto digit = [](char c) { return c >= '0' && c <= '9'; };
        if (!std::all_of(name.begin()+8, name.begin()+28, digit) ||
            !std::all_of(name.begin()+29, name.end(), digit)) return false;
        if (!regular_file(entry.path() / "owner") || !regular_file(entry.path() / ".active"))
            return false;
        std::ifstream owner(entry.path() / "owner");
        std::string stamp;
        return std::getline(owner, stamp) && stamp == "IIDXDOG-RESULT-DEBUG-SESSION-1";
    }

    static bool result_stem(const std::string &name) {
        auto number = [](const std::string &s) {
            return !s.empty() && std::all_of(s.begin(), s.end(),
                [](char c) { return c >= '0' && c <= '9'; });
        };
        if (name.compare(0, 7, "result-") != 0) return false;
        const auto sep = name.find('-', 7);
        return sep != std::string::npos && number(name.substr(7, sep-7)) &&
               number(name.substr(sep+1));
    }

    static bool contains_only_plugin_files(const fs::path &session) {
        for (const auto &entry : fs::directory_iterator(session)) {
            auto name = entry.path().filename().string();
            if (regular_file(entry.path())) {
                if (name == "owner" || name == ".active") continue;
                fs::path leaf(name);
                const auto ext = leaf.extension().string();
                if (ext != ".bmp" && ext != ".json" && ext != ".bgra") return false;
                auto stem = leaf.stem().string();
                constexpr std::string_view writing = "-writing";
                if (!stem.empty() && stem.front() == '.' && stem.size() > writing.size() &&
                    stem.compare(stem.size()-writing.size(), writing.size(), writing) == 0)
                    stem = stem.substr(1, stem.size()-1-writing.size());
                if (!result_stem(stem)) return false;
                continue;
            }
            // Keep recognizing original archive bundles, including partial
            // temporary bundles left behind by an older process.
            if (!fs::is_directory(entry.symlink_status())) return false;
            constexpr std::string_view suffix = "-writing";
            if (!name.empty() && name.front() == '.' && name.size() > suffix.size() &&
                name.compare(name.size()-suffix.size(),suffix.size(),suffix) == 0)
                name = name.substr(1, name.size()-1-suffix.size());
            if (!result_stem(name)) return false;
            for (const auto &file : fs::directory_iterator(entry))
                if (!regular_file(file.path()) ||
                    (file.path().filename() != "metadata.json" && file.path().filename() != "result.bmp" &&
                     file.path().filename() != "original-region.bgra"))
                    return false;
        }
        return true;
    }

    void begin_session(SessionLock &lock) {
        std::lock_guard<std::mutex> directory_lock(directory_mutex_);
        fs::create_directories(root_);
        if (!fs::is_directory(fs::symlink_status(root_)))
            throw std::runtime_error("RESULT debug directory is not a regular directory");
#ifndef _WIN32
        fs::permissions(root_, fs::perms::owner_all, fs::perm_options::replace);
#endif
        auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        fs::path candidate;
        do {
            std::ostringstream id;
            id << "session-" << std::setfill('0') << std::setw(20) << ns
               << '-' << std::setw(10) << ++sequence_;
            candidate = root_ / id.str();
        } while (!fs::create_directory(candidate));
        if (!lock.acquire(candidate / ".active", true))
            throw std::runtime_error("could not lock RESULT debug session");
        {
            std::ofstream owner(candidate / "owner");
            owner.exceptions(std::ios::badbit | std::ios::failbit);
            owner << "IIDXDOG-RESULT-DEBUG-SESSION-1\n";
            owner.close();
        }
        session_ = candidate;
    }

    int retention_locked() const {
        if (never_prune_) return 0;
        int retain = 0;
        for (const auto &[id, prefs] : sources_)
            if (prefs.enabled) retain = std::max(retain, prefs.retain);
        return retain;
    }

    void rotate_sessions(size_t retain) const {
        // Only prune marked plugin sessions older than the configured starts.
        // Legacy flat result-* bundles are not touched. Concurrent running
        // sessions survive and can be reconsidered on the next startup.
        try {
            std::vector<fs::path> saved;
            for (const auto &entry : fs::directory_iterator(root_))
                if (owned_session(entry)) saved.push_back(entry.path());
            std::sort(saved.begin(), saved.end());
            for (size_t i = 0; i + retain < saved.size(); ++i) {
                if (saved[i] == session_) continue;
                SessionLock old;
                if (!old.acquire(saved[i] / ".active", false) || !contains_only_plugin_files(saved[i]))
                    continue;
                std::error_code ignored;
                fs::remove_all(saved[i], ignored);
            }
        } catch (...) { /* A rotation error must not disable capture. */ }
    }

    std::string save(Job &job) {
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(job.time.time_since_epoch()).count();
        constexpr const char *ext[] = {".bmp", ".json", ".bgra"};
        std::string stem;
        std::array<fs::path, 3> temp, final;
        bool available;
        do {
            stem = "result-" + std::to_string(ms) + "-" + std::to_string(++sequence_);
            available = true;
            for (size_t i=0;i<3;++i) {
                final[i] = session_ / (stem + ext[i]);
                temp[i] = session_ / ("." + stem + "-writing" + ext[i]);
                if (fs::exists(fs::symlink_status(final[i])) ||
                    fs::exists(fs::symlink_status(temp[i]))) available = false;
            }
        } while (!available);
        std::array<bool, 3> published{};
        try {
            auto patch = add_badge(job);
            if (!patch.original.empty()) {
                std::ofstream underlay(temp[2], std::ios::binary);
                underlay.exceptions(std::ios::badbit | std::ios::failbit);
                underlay.write(reinterpret_cast<const char *>(patch.original.data()),
                               static_cast<std::streamsize>(patch.original.size()));
                underlay.close();
            }
            {
                std::ofstream image(temp[0], std::ios::binary);
                image.exceptions(std::ios::badbit | std::ios::failbit);
                write_bmp(image, job.bgra);
                image.close();
            }
            {
                std::ofstream meta(temp[1], std::ios::binary);
                meta.exceptions(std::ios::badbit | std::ios::failbit);
                write_metadata(meta, job, patch, stem);
                meta.close();
            }
            auto publish = [&](size_t i) {
                if (fs::exists(fs::symlink_status(final[i])))
                    throw std::runtime_error("RESULT debug output path already exists");
                fs::rename(temp[i], final[i]);
                published[i] = true;
            };
            if (!patch.original.empty()) publish(2);
            publish(0);
            publish(1); // Atomic per-file; the JSON marks the completed group.
        } catch (...) {
            std::error_code ignored;
            for (size_t i=0;i<3;++i) {
                fs::remove(temp[i], ignored);
                if (published[i]) fs::remove(final[i], ignored);
            }
            throw;
        }
        return (session_.filename() / final[0].filename()).generic_string();
    }

    void drain() {
        SessionLock session_lock;
        try {
            begin_session(session_lock);
        } catch (const std::exception &e) {
            {
                std::lock_guard<std::mutex> lock(mutex_);
                stopping_ = true;
                queue_.clear();
            }
            if (report_) report_(false, e.what());
            return;
        }
        for (;;) {
            Job job;
            {
                std::unique_lock<std::mutex> lock(mutex_);
                cv_.wait(lock, [&] { return stopping_ || !queue_.empty(); });
                if (queue_.empty()) {
                    const int retain = retention_locked();
                    lock.unlock();
                    if (retain > 0) rotate_sessions(static_cast<size_t>(retain));
                    return;
                }
                job = std::move(queue_.front()); queue_.pop_front();
            }
            try {
                auto name = save(job);
                if (report_) report_(true, name + " (" + job.info.reason + ")");
            } catch (const std::exception &e) {
                if (report_) report_(false, e.what());
            }
        }
    }
};
} // namespace iidx
