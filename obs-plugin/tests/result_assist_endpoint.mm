// Native replay of a late HP drop and fast skip. No OBS/network needed.
// Compile this test with the native catalog, overlay and OCR .mm sources.
// Include the implementation to exercise the actual private pixel detector.
#define main fixture_cli_main
#include "test_cli.mm"
#undef main
#include "../src/iidx_vision.cpp"
#include <cassert>
#include <iostream>

using namespace iidx;
using Frame=std::vector<uint8_t>;
using Panel=GaugePanelType;
namespace iidx {
struct TailTest {
    static void seed(IidxStreamTracker &t, int pct, bool reached=true) {
        ++t.session_id_;
        t.play_session_.emplace();
        auto &p=*t.play_session_;
        p.side="2P";p.side_setting="2P";p.gauge_type="assist";
        p.last_pct=pct;p.ever_reached_end=reached;p.is_battle=1;
        p.last_seen=IidxStreamTracker::Clock::now();
        ScoreRecord r;
        r.song_key="withyu30";r.title="With You";r.difficulty="ANOTHER";
        r.battle_type="DBM";r.mirror_type="OFF/MIR";r.ascr_known=true;r.has_ascr=true;
        r.score=3197;r.pgreat=1353;r.great=491;r.combo_break=45;r.fast=365;r.slow=351;
        t.pending_result_snapshot_=r;t.pending_assist_wait_=true;
        t.pending_assist_clear_confirmed_=true;t.pending_lamp_read_=false;
    }
    static auto fallback(IidxStreamTracker &t){return t.build_play_idle_fallback();}
};
}
static Frame graph(int x0,int border,bool final,int y_end=100) {
    Frame f(1920*1080*4,0);
    for(int y=0;y<259;y++) for(int x=0;x<504;x++){
        auto *p=&f[((70+y)*1920+x0+x)*4];
        p[0]=5;p[1]=y<border?0:48;p[2]=y<border?75:0;p[3]=255;
        // Historical 100% line stops well before the fixed terminal column.
        if(y==12 && x<470)p[2]=200;
        if(final && x>=494 && x<502 && y==y_end)p[2]=200;
    }
    return f;
}
int main(int argc,char **argv) {
    for(auto side:{"1P","2P"}) {
        int x=std::string(side)=="1P"?48:1368;
        auto early=graph(x,102,false);
        auto g=analyze_result_gauge(early.data(),7680,side);
        assert(g.has_gauge && g.is_assist && g.gauge_pct==-1);
        auto low=graph(x,102,true,97);
        g=analyze_result_gauge(low.data(),7680,side);
        assert(g.is_assist && g.gauge_pct>=60 && g.gauge_pct<79);
        auto high=graph(x,102,true,20);
        g=analyze_result_gauge(high.data(),7680,side);
        assert(g.is_assist && g.gauge_pct>=79);
        auto easy=graph(x,51,false);
        g=analyze_result_gauge(easy.data(),7680,side);
        assert(g.has_gauge && !g.is_assist);
    }
    assert(requires_assist_endpoint(false,Panel::Assist60,Panel::Assist60));
    assert(!requires_assist_endpoint(true,Panel::Assist60,Panel::Assist60));
    assert(!requires_assist_endpoint(false,Panel::EasyOrNormal80,Panel::Assist60));
    assert(!requires_assist_endpoint(false,Panel::Hard,Panel::Assist60));
    assert(!requires_assist_endpoint(false,Panel::Assist60,Panel::ExHard));
    assert(wait_for_assist_endpoint(true,-1,false,true));
    assert(!wait_for_assist_endpoint(true,62,false,true));
    assert(!wait_for_assist_endpoint(true,-1,true,true));
    assert(wait_for_assist_endpoint(true,-1,true,false));
    assert(!wait_for_assist_endpoint(false,-1,false,false));
    SongCatalog catalog;
    for(int pct:{62,80}) {
        IidxStreamTracker t(catalog);TailTest::seed(t,pct);
        Frame select(1920*1080*4,80);
        auto o=t.process_frame(select.data(),1920,1080,7680,"2P",false);
        assert(o.new_score && o.new_score->score==3197 && o.new_score->combo_break==45);
        assert(o.new_score->true_lamp==(pct==62?"A-CLEAR":"E-CLEAR"));
        assert(!o.new_score->needs_review());
    }
    IidxStreamTracker no_play_end(catalog);TailTest::seed(no_play_end,62,false);
    auto review=TailTest::fallback(no_play_end);
    assert(review && review->score==3197 && review->needs_review() && review->true_lamp.empty());
    // Calibration excludes With You. Full 80%-border result images are
    // independent geometry references; the two short Assist histories below
    // must not fake a terminal point, and the completed failed Assist line is
    // independently checked (FAILED bypasses it in production).
    if(argc>=6){
        for(int i=1;i<=2;i++){
            Frame f;assert(load_image_1080p_bgra(argv[i],f));
            auto g=analyze_result_gauge(f.data(),7680,i==1?"1P":"2P");
            assert(g.has_gauge && !g.is_assist);
        }
        for(int i=3;i<=4;i++){
            Frame f;assert(load_image_1080p_bgra(argv[i],f));
            auto g=analyze_result_gauge(f.data(),7680,"2P");
            assert(g.has_gauge && g.is_assist && g.gauge_pct==-1);
        }
        Frame f;assert(load_image_1080p_bgra(argv[5],f));
        auto g=analyze_result_gauge(f.data(),7680,"2P");
        std::cout<<"Independent completed Arabian Rave Night: "<<g.gauge_pct<<"%\n";
        assert(g.is_assist && g.gauge_pct>=45 && g.gauge_pct<=55);
    }
    if(argc==2 || argc>=7){
        Frame with_you;assert(load_image_1080p_bgra(argv[argc-1],with_you));
        auto g=analyze_result_gauge(with_you.data(),7680,"2P");
        std::cout<<"With You actual frame: "<<g.gauge_pct<<"%\n";
        assert(g.is_assist && (g.gauge_pct==-1 || (g.gauge_pct>=60 && g.gauge_pct<79)));
    }
    std::cout<<"Assist endpoint, timeout, early skip and failed/easy bypass passed\n";
}
