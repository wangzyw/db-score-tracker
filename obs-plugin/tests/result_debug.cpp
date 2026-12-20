#include "result_debug.hpp"
#include <cassert>
#include <future>
#include <iterator>
#include <thread>

namespace fs=std::filesystem;
using iidx::ResultDebugWriter;
using iidx::ResultDebugPreferences;
std::vector<fs::path> sessions(const fs::path &p) {
    std::vector<fs::path> out;
    for (const auto &d : fs::directory_iterator(p))
        if (d.is_directory() && fs::is_regular_file(d.path()/"owner") &&
            d.path().filename().string().find("session-")==0) out.push_back(d.path());
    std::sort(out.begin(),out.end());
    return out;
}
std::vector<fs::path> bundles(const fs::path &p) {
    std::vector<fs::path> out;
    for (const auto &d : fs::directory_iterator(p))
        if (d.is_regular_file() && d.path().extension()==".bmp") out.push_back(d.path());
    return out;
}
std::vector<uint8_t> bytes(const fs::path &p) {
    std::ifstream f(p,std::ios::binary);
    return {std::istreambuf_iterator<char>(f),{}};
}
std::string contents(const fs::path &p) { auto b=bytes(p); return {b.begin(),b.end()}; }

int main(int argc,char **argv) {
    assert(argc==2);
    fs::path root=argv[1];
    assert(!fs::exists(root));
    fs::create_directories(root);
    std::ofstream(root/"manual-note.txt")<<"keep";
    fs::create_directories(root/"result-123-1");
    std::ofstream(root/"result-123-1"/"metadata.json")<<"{}";
    std::ofstream(root/"result-123-1"/"result.bmp")<<"old flat";
    std::vector<uint8_t> frame(ResultDebugWriter::nbytes);
    for (size_t i=0;i<frame.size();++i) frame[i]=i%4==3?255:uint8_t((17*i+i/1920)%256);
    iidx::ResultEvidence e;
    e.reason="digit_component_rejected"; e.title="WiTH"; e.song_key="with"; e.difficulty="HYPER";
    e.side="2P"; e.mode="DBR"; e.raw.ex=2885; e.raw.bd=3; e.rejected_rows=1u<<4;
    auto ok=e; ok.reason="recognition_accepted";
    iidx::FrameOutcome both{"RESULT","Matched",std::nullopt};
    both.debug_result=e; both.accepted_result=ok;
    assert(iidx::result_debug_choice({},both)->reason==e.reason);
    auto off=ResultDebugPreferences{}; off.enabled=false;
    assert(!iidx::result_debug_choice(off,both));
    both.debug_result.reset();
    assert(!iidx::result_debug_choice({},both));
    auto yes=ResultDebugPreferences{}; yes.successful=true;
    assert(iidx::result_debug_choice(yes,both)->reason==ok.reason);
    both.state="IDLE"; assert(!iidx::result_debug_choice(yes,both));
    {
        auto t=iidx::ResultDebugEpisode::Clock::now(); iidx::ResultDebugEpisode gate;
        ResultDebugWriter w(root);
        assert(!w.capture(10,frame,e));
        w.update_source(10,off); assert(!w.capture(10,frame,e));
        w.update_source(10,{});
        assert(!w.capture(10,frame,ok));
        for (size_t i=1;i<=14;++i) {
            gate.play(i);
            gate.result(t+std::chrono::seconds(i*4),true,[&]{return w.capture(10,frame,e);});
            gate.result(t+std::chrono::seconds(i*4+1),true,[&]{assert(false);return false;});
        }
        w.update_source(10,yes);
        assert(w.capture(10,frame,ok,"DBR · ⑪CN"));
        w.update_source(20,yes);
        assert(w.capture(20,frame,ok,"DBR · ⑪CN")); // duplicate observation suppressed
    }
    auto first=sessions(root); assert(first.size()==1);
    auto bs=bundles(first.front()); assert(bs.size()==15);
    unsigned raw_count=0, decorated=0;
    for (const auto &b:bs) {
        assert(b.filename().string().find("result-")==0);
        auto file=bytes(b);
        assert(file.size()==frame.size()+54 && file[0]=='B' && file[1]=='M');
        auto meta=contents(fs::path(b).replace_extension(".json"));
        const auto underlay=fs::path(b).replace_extension(".bgra");
        assert(meta.find(b.filename().string())!=std::string::npos);
        if (!fs::exists(underlay)) {
            ++raw_count; assert(std::equal(frame.begin(),frame.end(),file.begin()+54));
            assert(meta.find("\"manual_review\"")!=std::string::npos);
        } else {
            ++decorated;
            assert(!std::equal(frame.begin(),frame.end(),file.begin()+54));
            assert(meta.find("\"recognized\"")!=std::string::npos);
            assert(meta.find("DBR · ⑪CN")!=std::string::npos);
            assert(meta.find(underlay.filename().string())!=std::string::npos);
            auto original=bytes(underlay); assert(original.size()==154*31*4);
            for(int row=0;row<31;++row)
                std::copy_n(original.begin()+row*154*4,154*4,file.begin()+54+((999+row)*1920+636)*4);
            assert(std::equal(frame.begin(),frame.end(),file.begin()+54));
        }
    }
    assert(raw_count==14 && decorated==1);
    for (const auto &entry : fs::directory_iterator(first.front())) assert(!entry.is_directory());
    // A real session can have original nested records; keep them until normal rotation.
    const auto legacy=first.front()/"result-123-2";
    fs::create_directory(legacy);
    std::ofstream(legacy/"result.bmp")<<"legacy original";
    std::ofstream(legacy/"metadata.json")<<"{}";
    std::ofstream(legacy/"original-region.bgra")<<"old badge pixels";
    const auto first_path=first.front();
    for(int i=1;i<ResultDebugWriter::default_session_limit;++i) {
        ResultDebugWriter w(root); w.update_source(1,{});
    }
    auto before=sessions(root); assert(before.size()==5);
    assert(contents(legacy/"result.bmp")=="legacy original");
    {
        ResultDebugWriter w(root);
        // The sixth startup never cleans while settings are unknown or before shutdown.
        for (int i=0;i<100 && sessions(root).size()<6;++i) std::this_thread::sleep_for(std::chrono::milliseconds(5));
        assert(sessions(root).size()==6 && fs::exists(first_path));
        w.update_source(1,{});
    }
    auto after=sessions(root);
    assert(after.size()==5 && !fs::exists(first_path));
    assert(std::equal(before.begin()+1,before.end(),after.begin()));
    assert(fs::is_regular_file(root/"manual-note.txt")&&fs::is_regular_file(root/"result-123-1"/"result.bmp"));
    for (auto n : {0,-4}) {
        ResultDebugWriter w(root);
        auto keep=ResultDebugPreferences{}; keep.retain=n;
        w.update_source(3,{}); w.update_source(7,keep); w.update_source(7,off);
    }
    assert(sessions(root).size()==7);
    { ResultDebugWriter w(root); w.update_source(1,off); }
    { ResultDebugWriter w(root); }
    assert(sessions(root).size()==9);
    {
        ResultDebugWriter w(root); auto seven=ResultDebugPreferences{}; seven.retain=7;
        auto two=ResultDebugPreferences{}; two.retain=2;
        w.update_source(1,two); w.update_source(2,seven);
    }
    assert(sessions(root).size()==7);
    const auto concurrent=root/"concurrent";
    std::promise<void> written;
    ResultDebugWriter active(concurrent,[&](bool good,const std::string &){assert(good);written.set_value();});
    active.update_source(1,{}); assert(active.capture(1,frame,e));
    assert(written.get_future().wait_for(std::chrono::seconds(5))==std::future_status::ready);
    auto held=sessions(concurrent).front();
    for(int i=0;i<5;++i){ResultDebugWriter other(concurrent);other.update_source(1,{});}
    assert(fs::exists(held));
    active.stop();
    {ResultDebugWriter other(concurrent);other.update_source(1,{});}
    assert(!fs::exists(held));

    const auto manual=root/"manual";
    {ResultDebugWriter w(manual);w.update_source(1,{});}
    auto kept=sessions(manual).front(); std::ofstream(kept/"note.txt")<<"keep";
    for(int i=0;i<5;++i){ResultDebugWriter w(manual);w.update_source(1,{});}
    assert(fs::is_regular_file(kept/"note.txt"));

    const auto badge_off=root/"no-badge";
    {
        ResultDebugWriter w(badge_off);yes.difficulty_overlay=false;w.update_source(1,yes);
        assert(w.capture(1,frame,ok,"DBR · ⑪CN"));
    }
    auto unstyled=bundles(sessions(badge_off).front()).front();
    assert(!fs::exists(fs::path(unstyled).replace_extension(".bgra")));
    auto unstyled_pixels=bytes(unstyled);
    assert(std::equal(frame.begin(),frame.end(),unstyled_pixels.begin()+54));
}
