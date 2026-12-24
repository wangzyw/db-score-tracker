// Native offline temporal regression; compile with -Isrc plus native
// iidx_vision.cpp, song_catalog_macos.mm, select_overlay_macos.mm, ocr_apple_vision.mm
// and Foundation/Vision/CoreGraphics/CoreText/ImageIO. Pass catalog and fixtures directory.
#define main fixture_cli_main
#include "test_cli.mm"
#undef main
#include <cassert>
namespace {
void mask(std::vector<uint8_t>& a,int x,int y,int w,int h) {
 for(int yy=y;yy<y+h;yy++) for(int xx=x;xx<x+w;xx++){
  auto *p=a.data()+(yy*1920+xx)*4;p[0]=p[1]=p[2]=30;p[3]=255;
 }
}
}
int main(int argc,char **argv) {
 iidx::SongCatalog d;assert(d.load_from_file(argv[1]));
 std::string f=argv[2];
 using V=std::vector<uint8_t>; V play,result,other;
 assert(load_image_1080p_bgra(f+"/stream_2p_play_flamingo_mid.jpg",play));
 assert(load_image_1080p_bgra(f+"/stream_2p_flamingo_aclear.jpg",result));
 assert(load_image_1080p_bgra(f+"/stream_2p_chaotic_sunbird_hclear.jpg",other));
 auto dark=play;mask(dark,1541,45,369,60);
 auto dark_result=result;
 mask(dark_result,560,950,780,80); // only title + artist; actual DP badge/difficulty/NOTES intact
 auto first_result=result;
 mask(first_result,1704,413,164,30); // missing lamp text, no fake data
 auto run=[](iidx::IidxStreamTracker&t,const V&p){auto o=t.process_frame(p.data(),1920,1080,7680,"2P");std::cout<<o.state<<": "<<o.status_summary<<(o.new_score?" EMIT":"")<<"\n";return o;};
 iidx::IidxStreamTracker t(d);
 assert(run(t,dark).status_summary.find("Flämingo")==std::string::npos);
 assert(run(t,dark).status_summary.find("Flämingo")==std::string::npos);
 auto a=run(t,play);assert(a.status_summary.find("Flämingo")==std::string::npos);
 std::this_thread::sleep_for(std::chrono::milliseconds(2200));
 a=run(t,play);assert(a.status_summary.find("Flämingo")!=std::string::npos);
 a=run(t,dark);assert(a.status_summary.find("Flämingo")!=std::string::npos);
 a=run(t,other);assert(!a.new_score && a.status_summary.find("chart agreement")!=std::string::npos);
 a=run(t,first_result);assert(!a.new_score && a.status_summary.find("Waiting for CLEAR TYPE")!=std::string::npos);
 a=run(t,dark_result);assert(a.new_score && a.new_score->song_key=="flamingo" && a.new_score->score==2974);
 // A stronger later result may arrive after all four quick OCR retries.
 iidx::IidxStreamTracker lonely(d);
 auto unreadable=result;
 mask(unreadable,560,950,780,80);
 mask(unreadable,700,1030,220,32);
 mask(unreadable,994,1030,235,32); // DP badge untouched
 for(int i=0;i<4;i++) {
   a=run(lonely,unreadable);
   assert(!a.new_score && a.status_summary.find("Song unmatched")!=std::string::npos);
 }
 a=run(lonely,unreadable);
 assert(!a.new_score && a.status_summary.find("next chart retry")!=std::string::npos);
 std::this_thread::sleep_for(std::chrono::milliseconds(1100));
 a=run(lonely,result);assert(a.new_score && a.new_score->song_key=="flamingo");
 // The real previously failed frame must contain independent template
 // pixels, not just a recognizable title: removing NOTES label or a
 // digit must leave difficulty unresolved rather than guess from catalog.
 V flowers;assert(load_image_1080p_bgra(f+"/stream_2p_flowers_faded.png",flowers));
 auto check=[&](const V& img){int x=-1,y=-1;assert(iidx::IidxStreamTracker::match_dp_result_badge(img.data(),7680,&x,&y)>=.80);
    return iidx::IidxStreamTracker::read_result_chart_rows(d,img.data(),7680,x,y,"",2543);
 };
 auto r=check(flowers);
 assert(r.matched && r.matched->song_key=="_hranman" && r.battle_notes==2058 &&
     r.difficulty_provenance=="unique-chart-from-visual-notes");
 V missing=flowers;mask(missing,1100,1038,99,17);assert(!check(missing).matched);
 missing=flowers;mask(missing,1020,1038,20,17);assert(!check(missing).matched);
 std::cout<<"temporal passed\n";
}
