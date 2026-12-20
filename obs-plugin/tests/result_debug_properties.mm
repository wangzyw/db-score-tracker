#include "../src/plugin_main.cpp"
#include <cassert>
extern "C" {
obs_data_t *obs_data_create();
void obs_data_release(obs_data_t *);
void obs_data_set_bool(obs_data_t *,const char *,bool);
void obs_data_set_int(obs_data_t *,const char *,long long);
void obs_properties_destroy(obs_properties_t *);
bool obs_property_visible(obs_property_t *);
const char *obs_property_long_description(obs_property_t *);
int obs_property_int_min(obs_property_t *);
void obs_properties_apply_settings(obs_properties_t *,obs_data_t *);
}
int main() {
    auto *s=obs_data_create();
    src_get_defaults(s);
    assert(obs_data_get_bool(s,"debug_mode"));
    assert(obs_data_get_int(s,"debug_session_retain")==5);
    assert(obs_data_get_bool(s,"debug_difficulty_overlay"));
    assert(!obs_data_get_bool(s,"debug_successful_recognition"));
    TrackerContext ctx; src_update(&ctx,s);
    assert(ctx.debug.enabled && ctx.debug.retain==5 && !ctx.debug.successful);
    auto *p=src_get_properties(&ctx);
    auto *enabled=obs_properties_get(p,"debug_mode");
    auto *retain=obs_properties_get(p,"debug_session_retain");
    assert(std::string(obs_property_long_description(enabled))=="Screenshot on failed recognition");
    assert(std::string(obs_property_long_description(retain)).find("startup-to-stop")!=std::string::npos);
    assert(obs_property_int_min(retain)<0);
    assert(obs_property_visible(retain));
    obs_data_set_bool(s,"debug_mode",false);
    obs_data_set_int(s,"debug_session_retain",-50);
    obs_properties_apply_settings(p,s);
    for(const char *key : {"debug_session_retain","debug_difficulty_overlay","debug_successful_recognition"})
        assert(!obs_property_visible(obs_properties_get(p,key)));
    src_update(&ctx,s);
    assert(!ctx.debug.enabled && ctx.debug.retain==-50 && ctx.enabled);
    obs_data_set_bool(s,"debug_mode",true);
    obs_properties_apply_settings(p,s);
    assert(obs_property_visible(retain));
    obs_properties_destroy(p); obs_data_release(s);
}
