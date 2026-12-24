// json-c is used only by the Windows target. Matching, scoring, cache
// invalidation, tier ranking and animation timing are shared with macOS.
#include "song_catalog_impl.hpp"
#include "select_overlay_impl.hpp"
#include <json-c/json.h>
#include <memory>
#include <climits>

static_assert(JSON_C_VERSION_NUM >= 0x001300,
              "json-c >= 0.19 is required for strict UTF-8 parsing (upstream #875)");

namespace iidx {
namespace {
using Json = std::unique_ptr<json_object, decltype(&json_object_put)>;
Json parse_json(const std::string &bytes) {
    Json empty(nullptr,&json_object_put);
    if (bytes.empty() || bytes.size()>=INT_MAX) return empty;
    std::unique_ptr<json_tokener,decltype(&json_tokener_free)> tok(json_tokener_new(),json_tokener_free);
    if (!tok) return empty;
    json_tokener_set_flags(tok.get(),JSON_TOKENER_STRICT | JSON_TOKENER_VALIDATE_UTF8);
    Json value(json_tokener_parse_ex(tok.get(),bytes.c_str(),int(bytes.size()+1)),&json_object_put);
    if (json_tokener_get_error(tok.get())!=json_tokener_success) return empty;
    return value;
}
json_object *get(json_object *o,const char *k) {
    json_object *v=nullptr;
    if (json_object_is_type(o,json_type_object)) json_object_object_get_ex(o,k,&v);
    return v;
}
std::string text(json_object *o,const char *k) {
    auto v=get(o,k);
    return json_object_is_type(v,json_type_string) ? json_object_get_string(v) : "";
}
template<typename F> bool each(json_object *array,F f) {
    if (!json_object_is_type(array,json_type_array)) return false;
    for (size_t i=0;i<json_object_array_length(array);++i) {
        auto obj=json_object_array_get_idx(array,i);
        if (json_object_is_type(obj,json_type_object)) f(obj);
    }
    return true;
}
template<typename F> bool read_tiers(const std::string &bytes,F add) {
    auto root=parse_json(bytes);
    return each(get(root.get(),"tiers"),[&](json_object *tier) {
        auto name=text(tier,"tier");
        if (name=="未划分") name.clear();
        each(get(tier,"charts"),[&](json_object *chart) {
            auto key=text(chart,"song_key"), diff=text(chart,"difficulty");
            if (!key.empty() && !diff.empty()) add(key,diff,name,chart);
        });
    });
}
} // namespace

bool SongCatalog::load_from_json_bytes(const std::string &bytes) {
    auto root=parse_json(bytes);
    std::vector<SongEntry> parsed;
    each(root.get(),[&](json_object *obj) {
        SongEntry entry;
        entry.key=text(obj,"key");
        entry.title=text(obj,"title");
        if (entry.key.empty() || entry.title.empty()) return;
        entry.full_title=text(obj,"full_title");
        if (entry.full_title.empty()) {
            entry.full_title=entry.title;
            const auto subtitle=text(obj,"subtitle");
            if (!subtitle.empty()) entry.full_title+=" "+subtitle;
        }
        entry.artist=text(obj,"artist");
        entry.in_ac=text(obj,"tag")=="ac_current";
        for (const char *ck:{"A","H","N","L","B"}) {
            auto c=get(get(obj,"SP"),ck);
            ChartInfo info;
            info.dp_fallback=!json_object_is_type(c,json_type_object);
            if (info.dp_fallback) c=get(get(obj,"DP"),ck);
            if (!c) continue;
            info.level=json_object_get_int(get(c,"level"));
            info.notes=json_object_get_int(get(c,"notes"));
            info.in_ac=text(c,"avail")=="AC";
            if (info.level>0 && info.level<=12 && info.notes>=0 && info.notes<=INT_MAX/4)
                entry.sp_charts.emplace(ck,info);
        }
        if (!entry.sp_charts.empty()) parsed.emplace_back(std::move(entry));
    });
    if (parsed.empty()) return false;
    songs_=std::move(parsed);
    prepare_song_index();
    return true;
}

bool TierScoreStore::load_dbr_table_json(const std::string &bytes) {
    return read_tiers(bytes,[&](const auto &key,const auto &diff,const auto &name,json_object *c){
        if (!name.empty()) map_[make_key(key,diff)].dbr_tier =
            json_object_get_boolean(get(c,"is_cn_isolated")) ? name+"CN" : name;
        update_live_score(key,diff,"DBR",text(c,"lamp"));
    });
}
bool TierScoreStore::load_dbm_table_json(const std::string &bytes) {
    return read_tiers(bytes,[&](const auto &key,const auto &diff,const auto &name,json_object *c){
        if (!name.empty()) map_[make_key(key,diff)].dbm_tier=name;
        update_live_score(key,diff,"DBM",text(c,"lamp"));
    });
}
bool TierScoreStore::load_scores_json(const std::string &bytes) {
    auto root=parse_json(bytes);
    return each(get(root.get(),"scores"),[&](json_object *s){
        auto lamp=text(s,"true_lamp");
        if (lamp.empty()) lamp=text(s,"clear_lamp");
        update_live_score(text(s,"song_key"),text(s,"difficulty"),text(s,"battle_type"),lamp);
    });
}
} // namespace iidx
