#include "ocr_windows.hpp"
#include "ocr_engine.hpp"
#include <tesseract/baseapi.h>
#include <tesseract/resultiterator.h>
#include <algorithm>
#include <memory>
#include <sstream>

namespace iidx {
namespace {
struct Engines {
    tesseract::TessBaseAPI english, titles;
    WorkerOcr *owner = nullptr;
};
thread_local Engines *worker = nullptr;
} // namespace

bool WorkerOcr::start(const char *dir) noexcept {
    if (worker || !dir || !*dir) return false;
    try {
        auto e = std::make_unique<Engines>();
        if (e->english.Init(dir,"eng",tesseract::OEM_LSTM_ONLY) ||
            e->titles.Init(dir,"eng+jpn",tesseract::OEM_LSTM_ONLY)) return false;
        std::vector<std::string> languages;
        e->titles.GetLoadedLanguagesAsVector(&languages);
        if (std::find(languages.begin(),languages.end(),"jpn")==languages.end()) return false;
        e->owner = this;
        worker = e.release();
        return true;
    } catch (...) { return false; }
}
WorkerOcr::~WorkerOcr() {
    if (worker && worker->owner == this) { delete worker; worker = nullptr; }
}

std::vector<OcrLine> ocr_recognize_bgra(const uint8_t *src,int w,int h,int stride,bool jp) {
    if (!worker || !src || w<=0 || h<=0 || w>8192 || h>8192 || stride<w*4) return {};
    auto &api = jp ? worker->titles : worker->english;
    std::vector<OcrLine> lines;
    try {
        std::vector<uint8_t> gray(size_t(w)*h);
        uint64_t total=0;
        for (int y=0;y<h;++y) {
            auto p=src+size_t(y)*stride;
            for (int x=0;x<w;++x,p+=4) {
                auto g=uint8_t((p[0]*29+p[1]*150+p[2]*77)>>8);
                gray[size_t(y)*w+x]=g;
                total+=g;
            }
        }
        if (total<gray.size()*128) for (auto &v:gray) v=255-v;
        api.SetPageSegMode(!jp && h<=100 ? tesseract::PSM_SINGLE_LINE : tesseract::PSM_SPARSE_TEXT);
        api.SetImage(gray.data(),w,h,1,w);
        api.SetSourceResolution(200);
        if (!api.Recognize(nullptr)) {
            std::unique_ptr<tesseract::ResultIterator> ri(api.GetIterator());
            constexpr auto line=tesseract::RIL_TEXTLINE;
            if (ri) do {
                int l,t,r,b;
                if (!ri->BoundingBox(line,&l,&t,&r,&b)) continue;
                std::unique_ptr<char[]> bytes(ri->GetUTF8Text(line));
                if (!bytes) continue;
                std::string text(bytes.get());
                auto start=text.find_first_not_of(" \t\r\n");
                if (start==std::string::npos) continue;
                text=text.substr(start,text.find_last_not_of(" \t\r\n")-start+1);
                lines.push_back({text,ri->Confidence(line)/100.f,(t+b)/(2.f*h),float(l)/w});
            } while (ri->Next(line));
        }
    } catch (...) { lines.clear(); }
    api.Clear();
    return lines;
}
std::string ocr_join_lines(const std::vector<OcrLine>& lines) {
    std::ostringstream os;
    for (size_t i=0;i<lines.size();++i) os << (i ? "\n" : "") << lines[i].text;
    return os.str();
}
}
