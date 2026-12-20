#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdbool>

#ifdef __cplusplus
extern "C" {
#endif

#define OBS_EXPORT __attribute__((visibility("default")))
#define MAKE_SEMANTIC_VERSION(major, minor, patch) \
    (((uint32_t)(major) << 24) | ((uint32_t)(minor) << 16) | (uint32_t)(patch))

#ifndef LIBOBS_API_VER
#define LIBOBS_API_VER MAKE_SEMANTIC_VERSION(33, 0, 3)
#endif

#define MAX_AV_PLANES 8

// Log levels
enum {
    LOG_ERROR = 100,
    LOG_WARNING = 200,
    LOG_INFO = 300,
    LOG_DEBUG = 400
};

typedef struct obs_module obs_module_t;
typedef struct obs_source obs_source_t;
typedef struct obs_data obs_data_t;
typedef struct obs_properties obs_properties_t;
typedef struct obs_property obs_property_t;

enum obs_source_type {
    OBS_SOURCE_TYPE_INPUT,
    OBS_SOURCE_TYPE_FILTER,
    OBS_SOURCE_TYPE_TRANSITION,
    OBS_SOURCE_TYPE_SCENE,
};

enum obs_text_type {
    OBS_TEXT_DEFAULT,
    OBS_TEXT_PASSWORD,
    OBS_TEXT_MULTILINE,
    OBS_TEXT_INFO,
};

enum obs_combo_format {
    OBS_COMBO_FORMAT_INVALID,
    OBS_COMBO_FORMAT_INT,
    OBS_COMBO_FORMAT_FLOAT,
    OBS_COMBO_FORMAT_STRING,
    OBS_COMBO_FORMAT_BOOL,
};

enum obs_combo_type {
    OBS_COMBO_TYPE_INVALID,
    OBS_COMBO_TYPE_EDITABLE,
    OBS_COMBO_TYPE_LIST,
    OBS_COMBO_TYPE_RADIO,
};

enum video_format {
    VIDEO_FORMAT_NONE,
    VIDEO_FORMAT_I420,
    VIDEO_FORMAT_NV12,
    VIDEO_FORMAT_YVYU,
    VIDEO_FORMAT_YUY2,
    VIDEO_FORMAT_UYVY,
    VIDEO_FORMAT_RGBA,
    VIDEO_FORMAT_BGRA,
    VIDEO_FORMAT_BGRX,
    VIDEO_FORMAT_Y800,
    VIDEO_FORMAT_I444,
    VIDEO_FORMAT_BGR3,
    VIDEO_FORMAT_I422,
    VIDEO_FORMAT_I40A,
    VIDEO_FORMAT_I42A,
    VIDEO_FORMAT_YUVA,
};

enum video_range_type {
    VIDEO_RANGE_DEFAULT,
    VIDEO_RANGE_PARTIAL,
    VIDEO_RANGE_FULL,
};

enum video_colorspace {
    VIDEO_CS_DEFAULT,
    VIDEO_CS_601,
    VIDEO_CS_709,
    VIDEO_CS_SRGB,
};

struct video_scale_info {
    enum video_format format;
    uint32_t width;
    uint32_t height;
    enum video_range_type range;
    enum video_colorspace colorspace;
};

#define OBS_SOURCE_VIDEO       (1u << 0)
#define OBS_SOURCE_AUDIO       (1u << 1)
#define OBS_SOURCE_ASYNC       (1u << 2)
#define OBS_SOURCE_ASYNC_VIDEO (OBS_SOURCE_ASYNC | OBS_SOURCE_VIDEO)

struct video_data {
    uint8_t *data[MAX_AV_PLANES];
    uint32_t linesize[MAX_AV_PLANES];
    uint64_t timestamp;
};

struct obs_source_frame {
    uint8_t *data[MAX_AV_PLANES];
    uint32_t linesize[MAX_AV_PLANES];
    uint32_t width;
    uint32_t height;
    uint64_t timestamp;
    enum video_format format;
    float color_matrix[16];
    bool full_range;
    uint16_t max_luminance;
    float color_range_min[3];
    float color_range_max[3];
    bool flip;
    uint8_t flags;
    uint8_t trc;
    volatile long refs;
    bool prev_frame;
};

// Prefix of OBS 33.x struct obs_source_info (obs_register_source_s uses sizeof(*info))
struct obs_source_info {
    const char *id;
    enum obs_source_type type;
    uint32_t output_flags;
    const char *(*get_name)(void *type_data);
    void *(*create)(obs_data_t *settings, obs_source_t *source);
    void (*destroy)(void *data);
    uint32_t (*get_width)(void *data);
    uint32_t (*get_height)(void *data);
    void (*get_defaults)(obs_data_t *settings);
    obs_properties_t *(*get_properties)(void *data);
    void (*update)(void *data, obs_data_t *settings);
};

// Imported from libobs.framework
void blog(int log_level, const char *format, ...) __attribute__((format(printf, 2, 3)));
void obs_register_source_s(const struct obs_source_info *info, size_t size);
void obs_add_raw_video_callback(
    const struct video_scale_info *conversion,
    void (*callback)(void *param, struct video_data *frame),
    void *param);
void obs_remove_raw_video_callback(
    void (*callback)(void *param, struct video_data *frame),
    void *param);
void obs_source_output_video(obs_source_t *source, const struct obs_source_frame *frame);
uint64_t os_gettime_ns(void);

obs_properties_t *obs_properties_create(void);
obs_property_t *obs_properties_get(obs_properties_t *, const char *);
void obs_property_set_visible(obs_property_t *, bool);
void obs_property_set_long_description(obs_property_t *, const char *);
typedef bool (*obs_property_modified_t)(obs_properties_t *, obs_property_t *, obs_data_t *);
void obs_property_set_modified_callback(obs_property_t *, obs_property_modified_t);
obs_property_t *obs_properties_add_bool(obs_properties_t *props, const char *name, const char *description);
obs_property_t *obs_properties_add_int(obs_properties_t *props, const char *name, const char *description, int min, int max, int step);
obs_property_t *obs_properties_add_float(obs_properties_t *props, const char *name, const char *description, double min, double max, double step);
obs_property_t *obs_properties_add_text(obs_properties_t *props, const char *name, const char *description, enum obs_text_type type);
obs_property_t *obs_properties_add_list(obs_properties_t *props, const char *name, const char *description, enum obs_combo_type type, enum obs_combo_format format);
size_t obs_property_list_add_string(obs_property_t *p, const char *name, const char *val);

void obs_data_set_default_string(obs_data_t *data, const char *name, const char *val);
void obs_data_set_default_int(obs_data_t *data, const char *name, long long val);
void obs_data_set_default_double(obs_data_t *data, const char *name, double val);
void obs_data_set_default_bool(obs_data_t *data, const char *name, bool val);

const char *obs_data_get_string(obs_data_t *data, const char *name);
long long obs_data_get_int(obs_data_t *data, const char *name);
double obs_data_get_double(obs_data_t *data, const char *name);
bool obs_data_get_bool(obs_data_t *data, const char *name);

#ifdef __cplusplus
}
#endif
