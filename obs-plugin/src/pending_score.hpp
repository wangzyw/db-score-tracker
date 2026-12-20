#pragma once
#include "iidx_vision.hpp"
#include <cerrno>
#include <cstdlib>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace iidx {
// Private, recoverable review records only. No credentials, frame data,
// retries or network activity. Key excludes the provisional mode and lamp.
class PendingStore {
    std::string dir_;
    std::string path(int uid, const ScoreRecord &r) const {
        std::string key=std::to_string(uid)+"|"+r.song_key+"|"+r.difficulty+"|"+std::to_string(r.score);
        uint64_t hash=14695981039346656037ULL;
        for (unsigned char ch:key) hash=(hash^ch)*1099511628211ULL;
        return dir_ + "/" + std::to_string(hash) + ".json";
    }
    static bool private_dir(const std::string &path) {
        if (mkdir(path.c_str(),0700)<0 && errno!=EEXIST) return false;
        struct stat st{};
        return lstat(path.c_str(),&st)==0 && S_ISDIR(st.st_mode) &&
               st.st_uid==geteuid() && !(st.st_mode&0077);
    }
public:
    explicit PendingStore(const char *home=std::getenv("HOME")) {
        if (home && *home) dir_=std::string(home)+"/Library/Application Support/iidx-dog-tracker/pending";
    }
    bool save(int uid, const ScoreRecord &r) const {
        if (!r.needs_review() || dir_.empty() ||
            !private_dir(dir_.substr(0,dir_.rfind('/'))) || !private_dir(dir_)) return false;
        auto target=path(uid,r), tmp=dir_+"/.score-XXXXXX";
        int fd=mkstemp(tmp.data());
        if (fd<0) return false;
        auto body=r.to_json(uid)+"\n";
        bool ok=write(fd,body.data(),body.size())==(ssize_t)body.size() && fsync(fd)==0;
        if (close(fd)<0) ok=false;
        if (ok) ok=link(tmp.c_str(),target.c_str())==0 || errno==EEXIST;
        unlink(tmp.c_str());
        return ok;
    }
    void resolved(int uid,const ScoreRecord &r) const {
        if (dir_.empty() || r.needs_review()) return;
        auto file=path(uid,r);
        if (access(file.c_str(),F_OK)==0 && private_dir(dir_.substr(0,dir_.rfind('/'))) && private_dir(dir_))
            rename(file.c_str(),(file+".resolved").c_str());
    }
};
} // namespace iidx
