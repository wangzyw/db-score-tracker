#pragma once
namespace iidx {
// One non-movable scope per OBS recognition worker.
class WorkerOcr {
public:
    WorkerOcr() = default;
    WorkerOcr(const WorkerOcr&) = delete;
    WorkerOcr& operator=(const WorkerOcr&) = delete;
    bool start(const char *directory) noexcept;
    ~WorkerOcr();
};
}
