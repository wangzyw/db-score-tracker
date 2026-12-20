#pragma once
#include "iidx_vision.hpp"
#include <windows.h>
#include <shlobj.h>
#include <filesystem>
#include <string>

namespace iidx {
// Store review-only JSON under the user's private LocalAppData, not Program
// Files or an OBS installation. Fail closed on reparse points/creation errors.
class PendingStore {
    std::filesystem::path dir_;
    std::filesystem::path target(int uid,const ScoreRecord &r) const {
        const auto key=std::to_string(uid)+"|"+r.song_key+"|"+r.difficulty+"|"+std::to_string(r.score);
        uint64_t hash=14695981039346656037ULL;
        for (unsigned char ch:key) hash=(hash^ch)*1099511628211ULL;
        return dir_/(std::to_wstring(hash)+L".json");
    }
    static bool directory(const std::filesystem::path &p,bool create) {
        if (create && !CreateDirectoryW(p.c_str(),nullptr) && GetLastError()!=ERROR_ALREADY_EXISTS)
            return false;
        auto a=GetFileAttributesW(p.c_str());
        return a!=INVALID_FILE_ATTRIBUTES && (a&FILE_ATTRIBUTE_DIRECTORY) && !(a&FILE_ATTRIBUTE_REPARSE_POINT);
    }
    bool ready(bool create) const {
        return !dir_.empty() && directory(dir_.parent_path(),create) && directory(dir_,create);
    }
public:
    PendingStore() {
        PWSTR local=nullptr;
        if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData,KF_FLAG_DEFAULT,nullptr,&local)))
            dir_=std::filesystem::path(local)/L"iidx-dog-tracker"/L"pending";
        CoTaskMemFree(local);
    }
    bool save(int uid,const ScoreRecord &r) const {
        if (!r.needs_review() || !ready(true)) return false;
        auto name=target(uid,r);
        auto temp=name.wstring()+L"."+std::to_wstring(GetCurrentProcessId())+L"."+
                  std::to_wstring(GetCurrentThreadId())+L"."+std::to_wstring(GetTickCount64())+L".tmp";
        auto body=r.to_json(uid)+"\n";
        if (body.size()>MAXDWORD) return false;
        HANDLE file=CreateFileW(temp.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
        if (file==INVALID_HANDLE_VALUE) return false;
        DWORD n=0;
        bool ok=WriteFile(file,body.data(),static_cast<DWORD>(body.size()),&n,nullptr) &&
                n==body.size() && FlushFileBuffers(file);
        if (!CloseHandle(file)) ok=false;
        if (ok && MoveFileExW(temp.c_str(),name.c_str(),MOVEFILE_WRITE_THROUGH)) return true;
        DWORD err=GetLastError();
        DeleteFileW(temp.c_str());
        return ok && (err==ERROR_ALREADY_EXISTS || err==ERROR_FILE_EXISTS);
    }
    void resolved(int uid,const ScoreRecord &r) const {
        if (r.needs_review() || !ready(false)) return;
        auto file=target(uid,r);
        MoveFileExW(file.c_str(),(file.wstring()+L".resolved").c_str(),
                    MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH);
    }
};
} // namespace iidx
