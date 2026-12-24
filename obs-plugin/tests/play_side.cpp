#include "iidx_vision.hpp"
#include "ocr_engine.hpp"

#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

using namespace iidx;
namespace {
constexpr int W=1920,H=1080,S=W*4;
int header_reads=0, option_reads=0;
using Frame=std::vector<uint8_t>;
void confirm(bool ok, const char *case_name) {
    if (!ok) { std::cerr<<case_name<<"\n"; std::exit(1); }
}
void put(Frame& f,int x,int y,int w,int h,uint8_t b,uint8_t g,uint8_t r) {
    for(int j=y;j<y+h;++j) for(int i=x;i<x+w;++i){
        auto p=&f[(j*W+i)*4];
        p[0]=b;p[1]=g;p[2]=r;p[3]=255;
    }
}
Frame play(int left, int right, bool graph_right=false) {
    Frame f(W*H*4,30); // lit PLAY layout, not a black transition
    auto badge=[&](int x) {
        put(f,x+11,140,175,26,0,0,0);
        put(f,x+12,142,173,23,8,140,190);
    };
    if (left) badge(55);
    if (right || !left) badge(1668); // retain a valid badge when both headers are unreadable
    put(f,729,876,459,34,220,150,20); // lit blue PLAY gauge
    put(f,912,835,4,15,255,255,255); // percentage "1"
    for(int x:{925,955}) {
        put(f,x,835,23,3,255,255,255);
        put(f,x,847,23,3,255,255,255);
        put(f,x,835,4,15,255,255,255);
        put(f,x+19,835,4,15,255,255,255);
    }
    put(f,10,45,1,1,left,0,0);
    put(f,1541,45,1,1,right,0,0);
    put(f,431,600,5,8,10,175,245); // E marker
    for(int y:{853,869}) {
        for(int x:{1640,1648,1656,270,278,286}) put(f,x,y,4,11,255,255,255);
    }
    if(graph_right) put(f,1490,0,430,20,20,155,250);
    return f;
}
}
namespace iidx {
std::vector<OcrLine> ocr_recognize_bgra(const uint8_t *p,int width,int height,int,bool) {
    if (width==738) {
        ++header_reads;
        if(p[0]==1) return {{"Alpha melody",1}};
        if(p[0]==2) return {{"Bravo sunset",1}};
        return {};
    }
    if (width==394 && height==56) return {{"HYPER",1}};
    ++option_reads;
    return {};
}
std::string ocr_join_lines(const std::vector<OcrLine>& v) {
   std::string s;for(const auto& a:v){if(!s.empty())s+='\n';s+=a.text;}return s;
}
struct TailTest {
    static auto &session(IidxStreamTracker& t){return *t.play_session_;}
    static void allow_probe(IidxStreamTracker& t) {
        if(t.play_session_)t.play_session_->next_side_probe=IidxStreamTracker::Clock::time_point::min();
    }
    static auto fallback(IidxStreamTracker& t){return t.build_play_idle_fallback();}
};
}
int main() {
    SongCatalog cat;
    confirm(cat.load_from_json_bytes(R"([{"key":"alpha","title":"Alpha melody","SP":{"H":{"level":10,"notes":500}}},{"key":"bravo","title":"Bravo sunset","SP":{"H":{"level":10,"notes":501}}}])"),"catalog");
    {
        SongCatalog m;
        confirm(m.load_from_json_bytes(R"([
          {"key":"ignisira","title":"Ignis†Iræ","artist":"BEMANI Sound Team 神","SP":{"H":{"level":10,"notes":1243},"A":{"level":12,"notes":1700}}},
          {"key":"other","title":"Ignos Irae","artist":"Other Composer","SP":{"H":{"level":7,"notes":200}}},
          {"key":"same1","title":"Shared title","artist":"Artist one","SP":{"H":{"level":8,"notes":333}}},
          {"key":"same2","title":"Shared title","artist":"Second musician","SP":{"H":{"level":10,"notes":334},"A":{"level":12,"notes":500}}},
          {"key":"dp","title":"DP only","DP":{"H":{"level":7,"notes":321}}}
        ])"),"title fixture loaded");
        const auto hyp=m.match_play_header("Ignis†Iræ\nLV.1O","HYPER");
        const auto ano=m.match_play_header("Ignis†Iræ\nLV.10","ANOTHER");
        confirm(hyp && hyp->song_key=="ignisira" && hyp->level==10 && hyp->battle_notes==2486,
                "PLAY ignores LV text and reads canonical H10");
        confirm(ano && ano->difficulty=="ANOTHER" && ano->level==12,"same song different type");
        for (auto invalid:{"", "HYPER ANOTHER", "HYPER\nANOTHER", "HYPER LV.10", "HPER"})
            confirm(!m.match_play_header("Ignis†Iræ",invalid),"PLAY requires one known chart badge");
        confirm(!m.match_play_header("ZZZYYYX\nBEMANI Sound Team 神","HYPER"),"artist cannot replace title");
        confirm(!m.match_play_header("Shared title","HYPER") && !m.match_play_header("Shared title","ANOTHER"),
                "tied song title stays ambiguous even when only one chart exists");
        const auto corroborated=m.match_play_header("Shared title\nSecond musician","HYPER");
        confirm(corroborated && corroborated->song_key=="same2","independent artist settles duplicate title");
        confirm(!m.match_play_header("Ignos Irae","ANOTHER"),"exact title lacking type doesn't become lookalike");
        confirm(!m.match_play_header("DP only","HYPER"),"DP-only chart not used for Battle note math");
    }
    auto step=[](IidxStreamTracker& tracker,const Frame& frame,const std::string& mode="AUTO",bool allow_probe=true){
        if(allow_probe)TailTest::allow_probe(tracker);
        auto o=tracker.process_frame(frame.data(),W,H,S,mode);
        confirm(o.state=="PLAY","PLAY fixture classified");return o;
    };
    auto left=play(1,0),right=play(0,2), both=play(1,2),same=play(1,1),none=play(0,0), orange=play(1,0,true);
    {
        IidxStreamTracker t(cat);
        header_reads=0;
        step(t,left);
        confirm(TailTest::session(t).side.empty() && header_reads==0,"first frame never locks");
        step(t,left);
        confirm(TailTest::session(t).side.empty() && header_reads==2,"first probe samples both sides");
        step(t,left,"AUTO",false);
        confirm(TailTest::session(t).side.empty() && header_reads==2,"cadence avoids double OCR");
        step(t,left);
        confirm(TailTest::session(t).side=="1P" && TailTest::session(t).matched_song->song_key=="alpha","locked unique 1P");
        step(t,right);
        confirm(TailTest::session(t).side=="1P" && header_reads==4,"locked side unaffected by flicker or opposite title");
        confirm(!TailTest::fallback(t),"AUTO 1P does not emit known unsafe PLAY-only digits");
        auto id=t.session_id();t.note_music_select_boundary();
        step(t,right);step(t,right);step(t,right);
        confirm(t.session_id()!=id && TailTest::session(t).side=="2P","SELECT resets for another song");
        step(t,right);
        confirm(TailTest::session(t).best_details.ex==333,"AUTO 2P uses locked 2P judges");
        auto f=TailTest::fallback(t);
        confirm(f && f->song_key=="bravo" && f->score==333,"locked 2P supplies original PLAY-only fallback");
    }
    for (const auto *ambiguous:{&both,&same,&none}) {
        IidxStreamTracker t(cat);header_reads=option_reads=0;
        for(int i=0;i<7;++i)step(t,*ambiguous);
        // After six fast probes, stay quiet until the slow retry clock opens.
        for(int i=7;i<18;++i)step(t,*ambiguous,"AUTO",false);
        auto &p=TailTest::session(t);
        confirm(p.side.empty() && !p.matched_song && p.is_battle==-1 && p.best_details.ex<0,
                "two recognized or no titles: no side, mode, or EX");
        confirm(header_reads==12,"six initial probes; no additional OCR before backoff");
        TailBatch b;b.session=t.session_id();b.samples.resize(TailBatch::capacity);b.count=1;
        t.accept_tail(b,"AUTO");
        confirm(option_reads==0 && !TailTest::fallback(t),"unknown AUTO never does tail OCR or creates fallback");
    }
    {
        IidxStreamTracker t(cat);step(t,left);step(t,left);step(t,both);step(t,left);
        confirm(TailTest::session(t).side.empty(),"ambiguous frame resets confirmation");
        step(t,left);confirm(TailTest::session(t).side=="1P","stable title after flicker");
    }
    {
        IidxStreamTracker t(cat);header_reads=0;
        step(t,none,"2P");step(t,none,"2P");
        confirm(!TailTest::session(t).matched_song && header_reads==1,
                "one unreadable manual frame must not permanently mark metadata checked");
        step(t,right,"2P",false);
        confirm(!TailTest::session(t).matched_song && header_reads==1,"manual probe backoff");
        step(t,right,"2P");
        confirm(TailTest::session(t).matched_song->song_key=="bravo" && header_reads==2,
                "manual retries a later readable frame");
        step(t,none,"2P");
        confirm(TailTest::session(t).matched_song->song_key=="bravo" && header_reads==2,
                "manual lock persists without further OCR");
    }
    {
        IidxStreamTracker t(cat);header_reads=0;
        for(int i=0;i<7;++i)step(t,none);
        step(t,right,"AUTO",false);
        confirm(!TailTest::session(t).matched_song && header_reads==12,"AUTO slow backoff");
        step(t,right);step(t,right);
        confirm(TailTest::session(t).matched_song->song_key=="bravo","AUTO resumes later and locks");
    }
    for(auto mode:{"1P","2P"}) {
        IidxStreamTracker t(cat);header_reads=0;step(t,both,mode);step(t,both,mode);step(t,both,mode);
        auto &p=TailTest::session(t);
        confirm(p.side==mode && header_reads==1 && p.best_details.ex==333 &&
                p.matched_song->song_key==(std::string(mode)=="1P" ? "alpha" : "bravo"),"manual side remains one OCR and original judges");
    }
    {
        IidxStreamTracker t(cat);step(t,orange);step(t,orange);
        confirm(TailTest::session(t).graph_votes==0,"unresolved AUTO ignores orange");
        step(t,orange);step(t,orange);
        confirm(TailTest::session(t).side=="1P" && TailTest::session(t).is_battle==0 &&
                TailTest::session(t).graph_votes==2,"resolved AUTO checks correct orange side");
        confirm(!TailTest::fallback(t),"normal DP never uses fallback");
    }
    {
        IidxStreamTracker t(cat);
        auto l=left;
        put(l,729,876,459,34,30,30,30);
        put(l,902,830,98,33,30,30,30);
        auto low=t.process_frame(l.data(),W,H,S,"1P");
        confirm(low.state=="PLAY" && low.song_near_end &&
                low.status_summary.find("?%")!=std::string::npos,
                "1P badge maintains PLAY with zero visible gauge and unreadable percent");
        auto black=Frame(W*H*4);
        confirm(t.process_frame(black.data(),W,H,S,"1P").waiting_result,
                "black immediately exits PLAY to WAIT_RESULT, no debounce");
    }
    {
        auto r=right;
        put(r,729,876,459,34,30,30,30);
        IidxStreamTracker t(cat);
        confirm(t.process_frame(r.data(),W,H,S,"2P").state=="PLAY","2P badge works without lit gauge");
        r=right;
        put(r,1660,129,214,45,30,30,30);
        confirm(t.process_frame(r.data(),W,H,S,"2P").waiting_result,"gauge alone cannot keep PLAY");
    }
    {
        IidxStreamTracker t(cat);
        confirm(t.process_frame(right.data(),W,H,S,"1P").state=="IDLE","wrong explicit side is not PLAY");
        confirm(t.process_frame(right.data(),W,H,S,"2P",false).state=="IDLE","SELECT override, even if badge-colored");
        auto art=right;
        put(art,1640,110,245,100,8,140,190);
        confirm(t.process_frame(art.data(),W,H,S,"2P").state=="IDLE","broad same-color artwork is not PLAY");
    }
    std::cout<<"PASS: native PLAY AUTO side, cadence, lock, judge, fallback and boundary fixtures\n";
}
