#import <Foundation/Foundation.h>
#include "song_catalog_impl.hpp"

namespace iidx {
bool SongCatalog::load_from_json_bytes(const std::string &json_bytes) {
    if (json_bytes.empty()) return false;
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json_bytes.data() length:json_bytes.size()];
        NSError *err = nil;
        id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (err || ![obj isKindOfClass:[NSArray class]]) return false;

        std::vector<SongEntry> parsed;
        NSArray *arr = (NSArray *)obj;
        parsed.reserve(arr.count);

        for (id item in arr) {
            if (![item isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *d = (NSDictionary *)item;
            NSString *key = d[@"key"];
            NSString *title = d[@"title"];
            if (![key isKindOfClass:[NSString class]] || ![title isKindOfClass:[NSString class]]) continue;

            SongEntry e;
            e.key = [key UTF8String];
            e.title = [title UTF8String];
            e.full_title = e.title;
            if ([d[@"full_title"] isKindOfClass:[NSString class]] && [(NSString *)d[@"full_title"] length] > 0) {
                e.full_title = [(NSString *)d[@"full_title"] UTF8String];
            } else if ([d[@"subtitle"] isKindOfClass:[NSString class]] && [(NSString *)d[@"subtitle"] length] > 0) {
                e.full_title += " "; e.full_title += [(NSString *)d[@"subtitle"] UTF8String];
            }
            if ([d[@"artist"] isKindOfClass:[NSString class]]) {
                e.artist = [(NSString *)d[@"artist"] UTF8String];
            }
            if ([d[@"tag"] isKindOfClass:[NSString class]]) {
                e.in_ac = [(NSString *)d[@"tag"] isEqualToString:@"ac_current"];
            }

            NSDictionary *sp = [d[@"SP"] isKindOfClass:[NSDictionary class]] ? d[@"SP"] : nil;
            NSDictionary *dp = [d[@"DP"] isKindOfClass:[NSDictionary class]] ? d[@"DP"] : nil;
            for (NSString *ck in @[ @"A", @"H", @"N", @"L", @"B" ]) {
                NSDictionary *c = (sp && [sp[ck] isKindOfClass:[NSDictionary class]]) ? sp[ck] : nil;
                const bool dp_fallback = !c;
                if (!c && dp && [dp[ck] isKindOfClass:[NSDictionary class]]) c = dp[ck];
                if (!c) continue;
                ChartInfo ci;
                ci.dp_fallback = dp_fallback;
                ci.level = [c[@"level"] intValue];
                ci.notes = [c[@"notes"] intValue];
                if ([c[@"avail"] isKindOfClass:[NSString class]]) {
                    ci.in_ac = [(NSString *)c[@"avail"] isEqualToString:@"AC"];
                }
                if (ci.level > 0) {
                    e.sp_charts[[ck UTF8String]] = ci;
                }
            }
            if (!e.sp_charts.empty()) {
                parsed.push_back(std::move(e));
            }
        }
        if (parsed.empty()) return false;
        songs_ = std::move(parsed);
    prepare_song_index();
        return true;
    }
}

} // namespace iidx
