// From obs-plugin: bash tests/run_tail.sh. No OBS, network, or score upload.
#define main fixture_cli_main
#include "test_cli.mm"
#undef main
#include "tail_capture.hpp"
#include "pending_score.hpp"
#include <cassert>
#include <filesystem>
#include <iostream>

using namespace iidx;
using namespace std::chrono;
using Frame = std::vector<uint8_t>;
using T=TailCapture;
static auto at(int64_t us) {return T::Clock::time_point(microseconds(us));}
static Frame frame(const char *name) {
    Frame out;
    assert(load_image_1080p_bgra(std::string("../tests/fixtures/stream_")+name+".jpg",out));
    return out;
}
static Frame shifted(const Frame &src,int dy) {
    auto f=src;
    for(int i=1020;i<1065;i++) memset(&f[(i*1920+915)*4],0,90*4);
    for(int i=329;i<395;i++) memset(&f[(i*1920+1492)*4],0,377*4);
    for(int i=333;i<354;i++)
        memcpy(&f[((i+dy)*1920+1492)*4],&src[(i*1920+1492)*4],377*4);
    return f;
}
namespace iidx {
struct TailTest {
    static auto &session(IidxStreamTracker &t) {return *t.play_session_;}
    static void seed(IidxStreamTracker &t,const MatchedChart &song,int db=1) {
        ++t.session_id_;
        t.play_session_.emplace();
        auto &p=session(t);
        p.side="2P"; // Test fixture seeds a resolved side.
        p.matched_song=song;
        p.last_seen=T::Clock::now();
        p.is_battle=db;
        p.ever_reached_end=true;
        p.best_details.ex=2904;
        p.ever_hard=true;
        p.last_pct=80;
    }
    static auto fallback(IidxStreamTracker &t) {return t.build_play_idle_fallback();}
};
}

int main(int argc,char**argv) {
    assert(argc==2);
    SongCatalog catalog;
    assert(catalog.load_from_file("../server/static/ocr/iidx_database.json"));
    auto song=catalog.match_title_only("Flämingo","HYPER",10);
    assert(song);
    auto black=frame("black_transition"), shutter=frame("shutter_zinrai");
    auto result=frame("2p_flamingo_aclear"), select=frame("2p_select_flamingo");
    auto normal=frame("2p_nonbattle_levelone"), full=frame("1p_elemental_failed");
    auto play=frame("2p_play_flamingo");
    auto low=shifted(result,32),mid=shifted(result,17),high=shifted(result,0);
    assert(parse_battle_options("BATTLE").mode.empty());
    assert(!parse_battle_options("OFF/MIR").battle);
    assert(parse_battle_options("BATTLE MIR RAN").conflict);
    assert(parse_battle_options("BATTLE MIR/OFF A-SCR").mirror=="MIR/OFF");
    assert(parse_battle_options("BATTLE RAN/RAN A-SCR").ascr);
    assert(parse_battle_options("BATTLE MIR").mirror.empty());
    T c;
    TailBatch out;
    out.samples.resize(TailBatch::capacity);
    int minimum=100,maximum=0,runs=0;
    for(int fps:{30,60}) for(int phase=0;phase<50;++phase) for(bool sh:{false,true}) {
        c.reset();
        c.arm(1,!sh,at(0));
        if(sh) assert(c.observe(shutter.data(),7680,at(1))==T::Ordinary);
        assert(c.observe(black.data(),7680,at(1000))==T::Hold);
        int start=101000+phase*1000;
        bool delivered=false;
        for(int k=1;k<40;k++) {
            int t=1000+int64_t(k)*1000000/fps;
            int dt=t-start;
            const Frame &f=dt<0?black:dt<85000?low:dt<165000?mid:dt<250000?high:select;
            if (c.observe(f.data(),7680,at(t))==T::Deliver) {
                assert(dt>=250000 && dt<335000);
                // Slow worker: later frames may not overwrite the handoff.
                assert(c.observe(black.data(),7680,at(t+500000))==T::Hold);
                c.take(out);
                assert(out.shutter==sh && out.session==1 && out.count>=4 && out.count<=6);
                minimum=std::min(minimum,int(out.count));
                maximum=std::max(maximum,int(out.count));
                delivered=true; ++runs;
                break;
            }
        }
        assert(delivered);
    }
    printf("%d skips at 30/60Hz, all 50ms phases, %d..%d bands\n",runs,minimum,maximum);
    for (int dy:{0,17,32}) {
        IidxStreamTracker tracker(catalog);
        TailTest::seed(tracker,*song);
        c.reset(); c.arm(1,true,at(0));
        assert(c.observe(play.data(),7680,at(1))==T::Ordinary);
        assert(c.observe(black.data(),7680,at(1000))==T::Hold);
        auto moved=shifted(result,dy);
        assert(c.observe(moved.data(),7680,at(51000))==T::Hold);
        assert(c.observe(select.data(),7680,at(102000))==T::Deliver);
        c.take(out);
        assert(!out.shutter);
        tracker.accept_tail(out,"2P");
        auto r=TailTest::fallback(tracker);
        assert(r && r->battle_type=="DBR" && r->mirror_type=="RAN/RAN" &&
               r->has_ascr && r->true_lamp=="H-CLEAR" && !r->needs_review());
        TailTest::seed(tracker,*song);
        tracker.accept_tail(out,"2P"); // prior generation
        auto q=TailTest::fallback(tracker);
        assert(q && q->battle_type=="DB?" && q->needs_review());
    }
    for(int db:{0,-1}) {
        IidxStreamTracker t(catalog);
        TailTest::seed(t,*song,db);
        assert(!TailTest::fallback(t));
    }
    IidxStreamTracker real(catalog);
    TailTest::seed(real,*song);
    c.reset(); c.arm(1,true,at(0));
    c.observe(black.data(),7680,at(0));
    assert(c.observe(low.data(),7680,at(70000))==T::Hold);
    assert(c.observe(full.data(),7680,at(100000))==T::Deliver);
    assert(c.observe(select.data(),7680,at(910000))==T::Hold);
    c.take(out);
    assert(out.count==2);
    real.accept_tail(out,"AUTO");
    auto result1=real.process_frame(full.data(),1920,1080,7680);
    assert(result1.new_score && result1.new_score->battle_type=="DBM" && result1.new_score->score==2868);
    assert(!real.process_frame(full.data(),1920,1080,7680).new_score);
    assert(!real.process_frame(normal.data(),1920,1080,7680).new_score);
    // The archived 1P fixture visibly reads FAST=517 / SLOW=657. Even a
    // truncated but valid-looking GOOD and a missing timing row must not
    // trigger any inference from GREAT+GOOD.
    auto erase_box = [](Frame &f, int x, int y, int w, int h) {
        for (int j=y; j<y+h; ++j) memset(&f[(j*1920+x)*4],0,w*4);
    };
    auto read_timing = [&](const Frame &f) {
        IidxStreamTracker tracker(catalog);
        return tracker.process_frame(f.data(),1920,1080,7680,"1P").new_score;
    };
    auto wrong_good = full;
    erase_box(wrong_good,448,841,51,21); // GOOD 484 -> 4
    auto raw_timing = read_timing(wrong_good);
    assert(raw_timing && raw_timing->good==4 &&
           raw_timing->fast==517 && raw_timing->slow==657);
    auto blank_fast = full;
    erase_box(blank_fast,93,978,83,15);
    auto missing_fast = read_timing(blank_fast);
    assert(missing_fast && missing_fast->fast==-1 && missing_fast->slow==657);
    auto blank_slow = full;
    erase_box(blank_slow,93,994,83,15);
    auto missing_slow = read_timing(blank_slow);
    assert(missing_slow && missing_slow->fast==517 && missing_slow->slow==-1);
    // Raster masks of evenly sized timing glyphs. The original 6 has three
    // pixels in the *old* right-upper sample (none in the raised one), while
    // the genuine 8 still has seven in the raised sample.
    static constexpr const char *six[] = {
        "00111111111000","11111111111000","11100000000000","11100000000000",
        "11111111111110","11111111111110","11100000000111","11100000000111",
        "11100000000111","11100000000111","01111111111110","00111111111100",
    };
    static constexpr const char *eight[] = {
        "00011111111000","01111111111110","11100000000111","11100000000111",
        "11100000000111","11111111111111","11111111111111","11100000000111",
        "11100000000111","11100000000111","01111111111110","00111111111000",
    };
    auto six_eight = full;
    erase_box(six_eight,93,994,83,15);
    auto stamp = [&](const auto &rows,int x) {
        for(int y=0;y<12;++y) for(int col=0;col<14;++col) {
            if(rows[y][col]=='1') memset(&six_eight[((995+y)*1920+x+col)*4],255,4);
        }
    };
    stamp(six,142);
    stamp(eight,159);
    auto timing_pair = read_timing(six_eight);
    assert(timing_pair && timing_pair->slow==68);
    // A complete 2 with a thin middle stroke. Its 11/44 mask used to
    // drop the digit altogether; exercise the native RESULT entry point.
    static constexpr const char *thin_two[] = {
        "000000000111000000000","111111111111111111111","111100000000000001111",
        "110000000000000000111","000000000000000000111","000000000000000000111",
        "000000000000000001111","111111111111111111111","111100000000000000000",
        "111000000000000000000","111000000000000000000","111000000000000000000",
        "111100000000000000000","111111111111111111111",
    };
    auto thin_judge = full;
    erase_box(thin_judge,381,869,134,21);
    for (int y=0;y<14;++y) for (int x=0;x<21;++x) {
        if (thin_two[y][x]=='1') memset(&thin_judge[((872+y)*1920+484+x)*4],255,4);
    }
    auto restored_two = read_timing(thin_judge);
    assert(restored_two && restored_two->bad==2 && restored_two->slow==657);


    c.reset(); c.arm(2,true,at(0)); c.observe(black.data(),7680,at(0));
    for(int k=1;k<=20;k++) assert(c.observe(mid.data(),7680,at(k*50000))==T::Hold);
    assert(c.observe(black.data(),7680,at(4100000))==T::Deliver);
    c.take(out);
    assert(out.count==20 && out.samples.size()==12);
    // A failed-song shutter before black can never promote HARD, even if
    // the worker had no opportunity to see the shutter as an ordinary frame.
    IidxStreamTracker failed(catalog);
    TailTest::seed(failed,*song);
    c.reset(); c.arm(1,false,at(0));
    c.observe(shutter.data(),7680,at(50000));
    c.observe(black.data(),7680,at(110000));
    c.observe(mid.data(),7680,at(160000));
    assert(c.observe(select.data(),7680,at(270000))==T::Deliver);
    c.take(out);
    failed.accept_tail(out,"2P");
    auto ff=TailTest::fallback(failed);
    assert(ff && ff->true_lamp=="FAILED" && ff->battle_type=="DBR");

    IidxStreamTracker early_mirror(catalog);
    // The actual 1P result is explicitly HYPER 10 (2496 Battle notes).
    auto elem=catalog.match_title_only("Elemental Creation","HYPER",10);
    assert(elem);
    TailTest::seed(early_mirror,*elem);
    TailTest::session(early_mirror).side="1P";
    c.reset(); c.arm(1,true,at(0));
    c.observe(black.data(),7680,at(0));
    assert(c.observe(full.data(),7680,at(66000))==T::Deliver);
    c.take(out);
    early_mirror.accept_tail(out,"1P");
    auto obscured=full;
    for (int j=329;j<393;j++) memset(&obscured[(1920*j+152)*4],0,377*4);
    auto bridged=early_mirror.process_frame(obscured.data(),1920,1080,7680,"1P");
    assert(bridged.new_score && bridged.new_score->battle_type=="DBM" &&
           bridged.new_score->mirror_type=="OFF/MIR" && bridged.new_score->score==2868);
    IidxStreamTracker uncertain(catalog);
    TailTest::seed(uncertain,*elem);
    TailTest::session(uncertain).side="1P";
    auto provisional=uncertain.process_frame(obscured.data(),1920,1080,7680,"1P");
    assert(!provisional.new_score && provisional.waiting_result);
    auto local=TailTest::fallback(uncertain);
    assert(local && local->battle_type=="DB?" && local->score==2868 && local->true_lamp=="FAILED");
    auto confirmed=uncertain.process_frame(full.data(),1920,1080,7680,"1P");
    assert(confirmed.new_score && confirmed.new_score->battle_type=="DBM");
    assert(!uncertain.process_frame(full.data(),1920,1080,7680,"1P").new_score);

    IidxStreamTracker unknown(catalog);
    TailTest::seed(unknown,*song);
    auto r=TailTest::fallback(unknown);
    assert(r && r->battle_type=="DB?" && r->to_json(1).find("\"has_ascr\":null")!=std::string::npos);
    std::filesystem::path root=argv[1];
    std::filesystem::create_directories(root/"Library/Application Support");
    PendingStore store(argv[1]);
    assert(store.save(1,*r) && store.save(1,*r));
    auto path=root/"Library/Application Support/iidx-dog-tracker/pending";
    int n=0;
    for(auto &f:std::filesystem::directory_iterator(path)) {
        struct stat st{};
        assert(stat(f.path().c_str(),&st)==0 && (st.st_mode&0777)==0600);
        ++n;
    }
    assert(n==1);
    r->battle_type="DBM"; r->mirror_type="MIR/OFF"; r->ascr_known=true;
    store.resolved(1,*r);
    for(auto &f:std::filesystem::directory_iterator(path)) assert(f.path().extension()==".resolved");
    puts("OK: rising options, session isolation, first DP handoff, full RESULT, no-Battle, DB? persistence");
}
