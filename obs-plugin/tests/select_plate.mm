// Run from obs-plugin, linking the real Mac canvas and song catalog:
// clang++ -O2 -std=c++17 -fobjc-arc -Isrc -framework Foundation -framework CoreGraphics \
//   -framework CoreText tests/select_plate.mm src/select_overlay_macos.mm \
//   src/song_catalog_macos.mm -o /tmp/iidx-plate-test && /tmp/iidx-plate-test
#include "select_overlay.hpp"
#include "ocr_engine.hpp"
#include <cassert>
#include <cstdio>
#include <vector>

static int scans = 0;
static int row = 550;
static bool identify_non_song = true;
static bool late_mode = false, late_ready = false;
static int late_observations = 0;
static int question_y = 0;
static int question_crop_ocr = 0;
static bool whole_song_list = false;
namespace iidx {
// Deterministic OCR responses; real plate sampling, motion lock, chart match and canvas.
std::vector<OcrLine> ocr_recognize_bgra(const uint8_t *data, int w, int, int stride, bool) {
    ++scans;
    if(whole_song_list) {
        std::vector<OcrLine> out;
        for(int i=0;i<15;++i)
            out.push_back({"Macho Gang",1,(30+50*i)/755.f,.08f});
        return out;
    }
    std::vector<OcrLine> lines = {{"Macho Gang", 1, (row-220)/755.f, .08f}};
    if (late_mode && (++late_observations == 1 || late_ready)) {
        // One stale but plausible title on the first pass. A lone observation
        // must not unlock this row prematurely even with a valid A10 plate.
        lines.push_back({"Macho Gang", 1, (700-220)/755.f, .08f});
    }
    if (question_y) {
        const auto *probe=data+size_t(question_y-220)*stride;
        for (int x=30;x<w;++x) if(probe[x*4+3]) {++question_crop_ocr;break;}
        lines.push_back({"LEVEL 9 ?????", 1, (question_y-220)/755.f, .08f});
    }
    if (identify_non_song) for (int y : {300, 350, 400, 450}) {
        lines.push_back({"RANDOM SELECT", 1, (y-220)/755.f, .08f});
    }
    return lines;
}
}

int main(int argc, char **argv) {
    using namespace iidx;
    SongCatalog songs;
    assert(songs.load_from_file(argc > 1 ? argv[1] : "../server/static/ocr/iidx_database.json"));
    assert(songs.match_title_only("Macho Gang", "HYPER", 7));
    assert(songs.match_title_only("Macho Gang", "ANOTHER", 10));
    assert(!songs.match_title_only("Macho Gang", "HYPER", 10));
    assert(!songs.match_title_only("Macho Gang", "ANOTHER", 7));
    assert(!songs.match_title_only("Macho Gang", "?", 10));
    TierScoreStore scores;
    const char *table = R"({"tiers":[
        {"tier":"A","charts":[{"song_key":"macho","difficulty":"ANOTHER","lamp":"FAILED"}]},
        {"tier":"H","charts":[{"song_key":"macho","difficulty":"HYPER","lamp":"E-CLEAR"}]}
    ]})";
    assert(scores.load_dbr_table_json(table) && scores.load_dbm_table_json(table));
    constexpr uint32_t red=0xffff1414, yellow=0xffffbd00, black=0xff101010;
    for (int y : {550, 600}) {
        row = y;
        std::vector<uint32_t> frame(1920*1080,black);
        auto rect = [&](int x,int y0,int w,int h,uint32_t color) {
            for(int j=y0; j<y0+h; ++j)
                for(int i=x; i<x+w; ++i) frame[j*1920+i] = color;
        };
        auto chart_list = [&](bool changed, uint32_t background) {
            for(int ty : {300, 350, 400, 450, y}) {
                const uint32_t banner = 0xff40a030;
                if (ty != y) rect(1245,ty-20,500,40,banner);
                rect(1306,ty-15,348,30,ty == y ? background : banner);
                for(int l=0;l<28;++l) {
                    uint32_t mix = (uint32_t)(7129*(ty+l+3)) * 2654435761u;
                    if (changed) mix = (mix >> 9) ^ (mix << 13);
                    const int x=1312+int((mix>>16)%39)*8;
                    const int dy=2*int(mix%8);
                    rect(x,ty-8+dy,4,9,0xffededed);
                }
            }
        };
        rect(1200,518,580,4,0xff00ffff);
        rect(1200,574,580,4,0xff00ffff);
        rect(1590,80,100,18,0xffff8800);
        chart_list(false,black);
        auto socket=[&](int y,bool present) {
            const int x=y==550?1240:1270;
            rect(x-29,y-21,68,43,black);
            if(present) rect(x-29,y-21,57,43,0xff616161);
        };
        auto paint_at=[&](int y,int n,uint32_t color) {
            const int x = y==550 ? 1240 : 1270;
            socket(y,n!=0);
            if (!n) return;
            int l=x-(n==10 ? 10 : 16);
            rect(l,y-12,32,6,color);
            rect(l+25,y-12,7,25,color);
            if (n==10) {
                rect(l-10,y-12,7,25,color);
                rect(l,y-12,7,25,color);
                rect(l,y+7,32,6,color);
            }
        };
        auto paint=[&](int n,uint32_t col) { paint_at(y,n,col); };
        SelectOverlayEngine engine(songs,scores);
        auto tick=[&](const char *mode="DBR") {
            return engine.process_frame((uint8_t*)frame.data(),1920*4,mode);
        };
        auto shown=[&](std::string diff,std::string tier,std::string lamp) {
            const auto &rows=engine.last_rows();
            assert(rows.size()==1);
            auto &r=rows.at(0);
            assert(r.difficulty==diff && r.tier==tier && r.lamp==lamp);
        };
        auto reveal = [&](const char *mode="DBR") {
            for (int i=0; i<12; ++i) {
                auto r=tick(mode);
                if (r.overlay_visible) {
                    assert(r.overlay_changed);
                    return;
                }
                assert(engine.last_rows().empty());
            }
            assert(false && "whole page should have been revealed");
        };
        int before=scans;
        paint(7,yellow);
        reveal();
        shown("HYPER","H","E-CLEAR");
        assert(scans==before+2);
        for(int i=0;i<60;++i) {
            chart_list(false,i%2?0xff492a60:0xff202c3c);
            rect(350+i%7,200,400,600,i%2?red:yellow);
            rect((y==550?1240:1270)-49,y-14,22,26,0xff34ff32); // narrow green lamp is not a menu bar
            paint(0,0);
            assert(!tick().overlay_changed);
        }
        shown("HYPER","H","E-CLEAR");
        assert(scans==before+2);

        paint(10,red);
        assert(!tick().overlay_changed); // deliberately frozen without list movement
        shown("HYPER","H","E-CLEAR");
        assert(!tick("DBM").overlay_visible);
        reveal("DBM");
        shown("ANOTHER","A","FAILED");
        assert(scans==before+4);
        engine.advance_animation(SelectOverlayEngine::Clock::now());
        const auto deadline=engine.next_animation();
        assert(deadline!=SelectOverlayEngine::Clock::time_point::max());
        const auto before_pixels=engine.overlay_bgra();
        assert(engine.advance_animation(deadline));
        assert(before_pixels!=engine.overlay_bgra());
        assert(!tick("DBM").overlay_changed && scans==before+4);

        chart_list(true,black);
        tick("DBM");
        assert(!tick("DBM").overlay_visible);
        assert(scans==before+4); // suspected/moving frames don't OCR
        paint(7,yellow);
        reveal("DBM");
        shown("HYPER","H","E-CLEAR");
        assert(scans==before+6);

        rect(1200,518,580,4,black);
        assert(!tick("DBM").in_select && engine.last_rows().empty());
        rect(1200,518,580,4,0xff00ffff);
        reveal("DBM");
        shown("HYPER","H","E-CLEAR");
        assert(scans==before+8);

        late_mode=true; late_ready=false; late_observations=0;
        paint_at(700,10,red);
        engine.reset();
        before=scans;
        for(int i=0;i<60;++i) {
            auto r=tick();
            assert(!r.overlay_visible && !r.overlay_changed && engine.last_rows().empty());
        }
        assert(scans>before+4 && scans<=before+14); // backs off; no partial timeout
        paint(10,red); // clear contrary plate while the page is still staged
        for(int i=0;i<10;++i) assert(!tick().overlay_changed);
        late_ready=true;
        int first_reveal=0;
        for(int i=0;i<40;++i) {
            auto r=tick();
            if(r.overlay_changed) {
                ++first_reveal;
                assert(r.overlay_visible && r.matched_rows==2);
                for(const auto &one:engine.last_rows()) assert(one.difficulty=="ANOTHER");
            }
        }
        assert(first_reveal==1); // replacement decision and late row published together
        before=scans;
        for(int i=0;i<60;++i) assert(!tick().overlay_changed);
        assert(scans==before); // no OCR once the full page is fixed
        late_mode=false;
        const int marker_y=y==550?600:550;
        const int marker_x=marker_y==550?1240:1270;
        const int tx=marker_y==550?1290:1318;
        paint_at(700,0,0);
        question_y=marker_y;

        // "LEVEL 9" is lettering beside the independent socket location.
        // No plate means the title lane must never be supplied to OCR.
        socket(marker_y,false);
        rect(tx+24,marker_y-9,90,14,0xffe7e7e7);
        question_crop_ocr=0;
        engine.reset();
        reveal();
        assert(question_crop_ocr==0);

        // A present socket with damaged ink is not absent. Other staged
        // rows may be read, but not the uncertain row and nothing reveals.
        socket(marker_y,true);
        rect(marker_x-10,marker_y-4,21,7,0xffffbd00);
        engine.reset();
        for(int n=0;n<30;++n) assert(!tick().overlay_visible);
        assert(question_crop_ocr==0);
        paint_at(marker_y,10,red);
        int prior_scans=scans;
        for(int n=0;n<30;++n) assert(!tick().overlay_visible);
        assert(scans>prior_scans && question_crop_ocr>0); // only now OCR eligible

        // The nonnumeric amber badge is local; title-region color/text is
        // irrelevant. Do not confuse it with a damaged numeric badge.
        engine.reset();
        paint_at(marker_y,10,red);
        tick(); tick(); // one speculative numeric observation before the marker
        socket(marker_y,true);
        constexpr uint32_t amber=0xffde6938;
        rect(marker_x-10,marker_y-10,20,7,amber);
        rect(marker_x-3,marker_y+9,7,4,amber);
        question_crop_ocr=0;
        reveal();
        assert(question_crop_ocr==0);
        shown("ANOTHER","A","FAILED");
        question_y=0;
        whole_song_list=true;
        for(int i=0;i<15;++i) paint_at(250+50*i,7,yellow);
        engine.reset();
        before=scans;
        int atomic_count=0;
        for(int i=0;i<12;++i) {
            auto r=tick();
            if(r.overlay_changed) {
                ++atomic_count;
                assert(r.overlay_visible && r.matched_rows==15);
                assert(!r.acquiring);
            } else if(!r.overlay_visible) {
                assert(engine.last_rows().empty());
            }
        }
        assert(atomic_count==1 && scans==before+2);
        whole_song_list=false;
        printf("slot y=%d: no partial page, stale evidence, blanks/header, mode/exit/scroll, animation passed\n",y);
    }
}
