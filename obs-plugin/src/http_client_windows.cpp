#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winhttp.h>

#include "http_client.hpp"
#include <algorithm>
#include <climits>
#include <string_view>

namespace iidx {
namespace {
struct InternetHandle {
    explicit InternetHandle(HINTERNET h) : handle(h) {}
    InternetHandle(const InternetHandle &) = delete;
    InternetHandle &operator=(const InternetHandle &) = delete;
    ~InternetHandle() { if (handle) WinHttpCloseHandle(handle); }
    HINTERNET handle;
};

std::wstring widen(std::string_view input) {
    if (input.empty() || input.size() > INT_MAX || input.find('\0') != input.npos) return {};
    const int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input.data(),
                                         static_cast<int>(input.size()), nullptr, 0);
    std::wstring out(n, L'\0');
    if (n && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input.data(),
                                   static_cast<int>(input.size()), out.data(), n)) return {};
    return out;
}

HttpResponse failure(const char *stage) {
    const DWORD code = GetLastError();
    return {0, {}, std::string(stage) + " (WinHTTP " + std::to_string(code) + ")"};
}

HttpResponse request(const std::string &url, bool post, const std::string &body,
                     const std::string &bearer, int timeout_sec) {
    constexpr DWORD max_bytes = 64u * 1024u * 1024u;
    const auto wide_url = widen(url);
    if (wide_url.empty() || body.size() > max_bytes) return {0, {}, "Invalid URL or body size"};
    URL_COMPONENTS parts{};
    parts.dwStructSize = sizeof parts;
    parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength =
        parts.dwUserNameLength = parts.dwPasswordLength = DWORD(-1);
    if (!WinHttpCrackUrl(wide_url.c_str(), 0, 0, &parts) || !parts.dwHostNameLength ||
        parts.dwUserNameLength || parts.dwPasswordLength ||
        (parts.nScheme != INTERNET_SCHEME_HTTP && parts.nScheme != INTERNET_SCHEME_HTTPS))
        return {0, {}, "Invalid HTTP URL"};

    const bool tls = parts.nScheme == INTERNET_SCHEME_HTTPS;
    const std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
    if (!bearer.empty() && !tls && host != L"localhost" && host != L"127.0.0.1" &&
        host != L"[::1]" && host != L"::1")
        return {0, {}, "Bearer authentication requires HTTPS (except local loopback)"};
    std::wstring target = parts.dwUrlPathLength ?
        std::wstring(parts.lpszUrlPath, parts.dwUrlPathLength) : L"/";
    if (parts.dwExtraInfoLength) target.append(parts.lpszExtraInfo, parts.dwExtraInfoLength);
    if (const auto hash = target.find(L'#'); hash != target.npos) target.resize(hash);

    std::wstring headers;
    if (post) headers = L"Content-Type: application/json\r\n";
    if (!bearer.empty()) {
        if (!std::all_of(bearer.begin(), bearer.end(), [](unsigned char c) { return c >= 33 && c <= 126; }))
            return {0, {}, "Invalid bearer token"};
        headers += L"Authorization: Bearer " + widen(bearer) + L"\r\n";
    }
    InternetHandle session(WinHttpOpen(L"IIDXDogOBS/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (!session.handle) return failure("Open");
    const int ms = std::clamp(timeout_sec, 1, 120) * 1000;
    if (!WinHttpSetTimeouts(session.handle, ms, ms, ms, ms)) return failure("Set timeouts");
    InternetHandle connection(WinHttpConnect(session.handle, host.c_str(), parts.nPort, 0));
    if (!connection.handle) return failure("Connect");
    InternetHandle exchange(WinHttpOpenRequest(connection.handle, post ? L"POST" : L"GET",
                            target.c_str(), nullptr, WINHTTP_NO_REFERER,
                            WINHTTP_DEFAULT_ACCEPT_TYPES, tls ? WINHTTP_FLAG_SECURE : 0));
    if (!exchange.handle) return failure("Open request");
    DWORD policy = post ? WINHTTP_OPTION_REDIRECT_POLICY_NEVER : WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
    if (!WinHttpSetOption(exchange.handle, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof policy))
        return failure("Set redirect policy");
    if (!WinHttpSendRequest(exchange.handle,
                            headers.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : headers.c_str(),
                            static_cast<DWORD>(headers.size()),
                            body.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char *>(body.data()),
                            static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()), 0))
        return failure("Send");
    if (!WinHttpReceiveResponse(exchange.handle, nullptr)) return failure("Receive");

    DWORD status = 0, status_size = sizeof status;
    if (!WinHttpQueryHeaders(exchange.handle, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                             WINHTTP_HEADER_NAME_BY_INDEX, &status, &status_size, WINHTTP_NO_HEADER_INDEX))
        return failure("Read status");
    HttpResponse response{static_cast<int>(status), {}, {}};
    char buf[16384];
    for (;;) {
        DWORD n = 0;
        if (!WinHttpReadData(exchange.handle, buf, sizeof buf, &n)) return failure("Read response");
        if (!n) return response;
        if (response.body.size() + n > max_bytes) return {0, {}, "HTTP response exceeds 64 MiB"};
        response.body.append(buf, n);
    }
}
} // namespace

HttpResponse http_get(const std::string &url, int timeout_sec) {
    return request(url, false, {}, {}, timeout_sec);
}
HttpResponse http_post_json(const std::string &url, const std::string &json_body,
                            const std::string &bearer_token, int timeout_sec) {
    return request(url, true, json_body, bearer_token, timeout_sec);
}
} // namespace iidx
