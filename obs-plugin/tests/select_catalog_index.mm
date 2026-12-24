// Mac offline: clang++ -std=c++17 -O2 -fobjc-arc -Isrc -framework Foundation
// tests/select_catalog_index.mm src/song_catalog_macos.mm -o <test> && <test>
#include "song_catalog.hpp"
#include <cassert>
#include <cstdio>
using namespace iidx;
int main() {
    SongCatalog db;
    const char *rows=R"([
      {"key":"old","title":"Fuzzy Test","tag":"cs_only","SP":{"H":{"level":7,"notes":100}}},
      {"key":"arcade","title":"Fuzzy-Test","tag":"ac_current","SP":{"H":{"level":7,"notes":201}}},
      {"key":"prefix","title":"Fuzzy Test EX","tag":"ac_current","SP":{"H":{"level":8,"notes":300}}},
      {"key":"a","title":"同名曲","tag":"ac_current","SP":{"H":{"level":7,"notes":200}}},
      {"key":"b","title":"同名曲","tag":"ac_current","SP":{"H":{"level":8,"notes":211}}},
      {"key":"sp","title":"日本の歌","tag":"ac_current","SP":{"H":{"level":9,"notes":400}}},
      {"key":"dp","title":"ＤＰ専用","tag":"ac_current","DP":{"H":{"level":9,"notes":400}}}
    ])";
    assert(db.load_from_json_bytes(rows));
    auto m=db.match_title_only("FUZZY.TEST","HYPER",7);
    assert(m && m->song_key=="arcade" && m->battle_notes==402);
    assert(!db.match_title_only("Fuzzy Test","HYPER",8)); // do not substitute EX
    assert(!db.match_title_only("同名曲","HYPER",7)); // do not break same-rank ties by level
    assert(!db.match_title_only("同名曲","HYPER",8));
    assert(db.match_title_only("日本の歌","HYPER",9));
    assert(!db.match_title_only("ＤＰ専用","HYPER",9));
    assert(!db.load_from_json_bytes("[]") && db.match_title_only("日本の歌","HYPER",9));
    assert(db.load_from_json_bytes(R"([{"key":"new","title":"New Song","SP":{"H":{"level":5,"notes":42}}}])"));
    assert(!db.match_title_only("日本の歌","HYPER",9));
    assert(db.match_title_only("New Song","HYPER",5));
    std::puts("SELECT catalog: collisions, Unicode, AC ranking, mismatched/DP-only chart, reload/failure passed");
}
