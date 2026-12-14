#pragma once

#include <string>

namespace iidx {

struct HttpResponse {
    int status_code = 0;
    std::string body;
    std::string error;
};

HttpResponse http_get(const std::string &url, int timeout_sec = 10);
HttpResponse http_post_json(
    const std::string &url,
    const std::string &json_body,
    const std::string &bearer_token = "",
    int timeout_sec = 10);

} // namespace iidx
