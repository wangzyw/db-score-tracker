// Offline native regression: clang++ -std=c++17 -O2 -fobjc-arc -Isrc -framework Foundation tests/song_catalog_shared.mm src/song_catalog_macos.mm -o <test> && <test> ../data/iidx_database.json
#include "song_catalog.hpp"
#include <cassert>
#include <iostream>
using namespace iidx;
int main(int argc,char** argv) {
 SongCatalog d;
 assert(d.load_from_file(argv[1]));
 auto play=[&](const std::string& t,const std::string&a,const std::string&diff){auto m=d.match_play_header(t+"\n"+a,diff);std::cout<<"PLAY "<<t<<" "<<a<<" "<<diff<<" -> "<<(m?m->song_key:"UNMATCHED")<<"\n";return m?m->song_key:"";};
 assert(play("華爛漫 -Flowers-","TЁЯRA","ANOTHER")=="_hranman");
 assert(play("零 -ZERO-","TЁЯRA","LEGGENDARIA")=="_zero");
 assert(play("SOLID STATE SQUAD -RISEN RELIC REMIX-","Remixed by xi","HYPER")=="sss_rrr");
 assert(play("SOLID STATE SQUAD","","HYPER").empty());
 assert(play("SOLID STATE SQUAD","kors k Vs. L.E.D.","HYPER")=="sssquad");
 assert(play("RISEN RELIC REMIX","Remixed by xi","HYPER")=="sss_rrr");
 assert(play("RISEN RELIC REMIX","unrelated","HYPER").empty());
 assert(play("ZERO","TЁЯRA","LEGGENDARIA")=="_zero");
 auto check=[&](const std::string&t,const std::string&a,const std::string&diff,int n,int ex){auto m=d.match_result_rows(t,a,diff,n,ex);std::cout<<"RESULT "<<t<<" "<<a<<" "<<diff<<" "<<n<<" -> "<<(m?m->song_key:"UNMATCHED")<<"\n";return m?m->song_key:"";};
 assert(check("- ZERO-","TE9RA","LEGGENDARIA",2760,3655)=="_zero");
 assert(check("- ZERO-","TEЯRA","LEGGENDARIA",2760,3655)=="_zero");
 assert(check("- ZERO-","OTHER","LEGGENDARIA",2760,3655).empty());
 assert(check("- ZERO-","TE9RA","LEGGENDARIA",2758,3655).empty());
 assert(check("- ZERO-","TE9RA","",2760,3655).empty());
 assert(check("- ZERO-","TE9RA","LEGGENDARIA",-1,3655).empty());
 assert(check("","TE9RA","LEGGENDARIA",2760,3655).empty());
 const char *collision=R"([{"key":"one","title":"甲","subtitle":"-ZERO-","artist":"TЁЯRA","SP":{"L":{"level":10,"notes":1380}}},{"key":"two","title":"乙","subtitle":"-ZERO-","artist":"TEЯRA","SP":{"L":{"level":10,"notes":1380}}}])";
 assert(d.load_from_json_bytes(collision));
 assert(check("- ZERO-","TE9RA","LEGGENDARIA",2760,3655).empty());
 assert(d.load_from_file(argv[1]));
 auto inferred=d.infer_result_difficulty_from_notes("華燗漫 -Flowers-","TEARA",2058,2543);
 assert(inferred && inferred->song_key=="_hranman" && inferred->difficulty=="ANOTHER");
 assert(!d.infer_result_difficulty_from_notes("華燗漫 -Flowers-","OTHER",2058,2543));
 assert(!d.infer_result_difficulty_from_notes("華燗漫 -Flowers-","TEARA",2056,2543));
 assert(!d.infer_result_difficulty_from_notes("","TEARA",2058,2543));
 assert(!d.infer_result_difficulty_from_notes("華燗漫 -Flowers-","TEARA",2058,4117));
 const char *double_chart=R"([{"key":"a","title":"Known Song","artist":"Known Artist","SP":{"A":{"level":9,"notes":1000,"avail":"AC"},"H":{"level":8,"notes":1000,"avail":"AC"}}}])";
 assert(d.load_from_json_bytes(double_chart));
 assert(!d.infer_result_difficulty_from_notes("Known Song","Known Artist",2000,3000));
 std::cout<<"all passed\n";
}
