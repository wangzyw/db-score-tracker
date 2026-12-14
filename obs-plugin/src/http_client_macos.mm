#import <Foundation/Foundation.h>
#include "http_client.hpp"

namespace iidx {

static HttpResponse run_request(NSURLRequest *req, int timeout_sec) {
    HttpResponse out;
    @autoreleasepool {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        cfg.timeoutIntervalForRequest = timeout_sec;
        cfg.timeoutIntervalForResource = timeout_sec + 5;
        NSURLSession *session = [NSURLSession sessionWithConfiguration:cfg];

        __block NSData *respData = nil;
        __block NSURLResponse *respObj = nil;
        __block NSError *respErr = nil;

        NSURLSessionDataTask *task = [session dataTaskWithRequest:req
            completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
                respData = data;
                respObj = response;
                respErr = error;
                dispatch_semaphore_signal(sem);
            }];
        [task resume];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout_sec + 5) * NSEC_PER_SEC));
        [session finishTasksAndInvalidate];

        if (respErr) {
            out.error = std::string([[respErr localizedDescription] UTF8String]);
        }
        if ([respObj isKindOfClass:[NSHTTPURLResponse class]]) {
            out.status_code = (int)[(NSHTTPURLResponse *)respObj statusCode];
        }
        if (respData && respData.length > 0) {
            out.body.assign((const char *)respData.bytes, (size_t)respData.length);
        }
    }
    return out;
}

HttpResponse http_get(const std::string &url, int timeout_sec) {
    @autoreleasepool {
        NSString *nsUrl = [NSString stringWithUTF8String:url.c_str()];
        NSURL *u = [NSURL URLWithString:nsUrl];
        if (!u) return {0, "", "Invalid URL"};
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:u];
        req.HTTPMethod = @"GET";
        return run_request(req, timeout_sec);
    }
}

HttpResponse http_post_json(
    const std::string &url,
    const std::string &json_body,
    const std::string &bearer_token,
    int timeout_sec) {
    @autoreleasepool {
        NSString *nsUrl = [NSString stringWithUTF8String:url.c_str()];
        NSURL *u = [NSURL URLWithString:nsUrl];
        if (!u) return {0, "", "Invalid URL"};
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:u];
        req.HTTPMethod = @"POST";
        [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        if (!bearer_token.empty()) {
            NSString *auth = [NSString stringWithFormat:@"Bearer %s", bearer_token.c_str()];
            [req setValue:auth forHTTPHeaderField:@"Authorization"];
        }
        req.HTTPBody = [NSData dataWithBytes:json_body.data() length:json_body.size()];
        return run_request(req, timeout_sec);
    }
}

} // namespace iidx
