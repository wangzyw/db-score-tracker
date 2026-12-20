#define NOMINMAX
#include <windows.h>
#include "ocr_windows.hpp"
#include "ocr_engine.hpp"
#include <iostream>
int main(int argc,char **argv) {
    iidx::WorkerOcr worker;
    if (argc!=2 || !worker.start(argv[1])) return 1;
    constexpr int w=420,h=84;
    HDC dc=CreateCompatibleDC(nullptr);
    BITMAPINFO info{};
    info.bmiHeader={sizeof(BITMAPINFOHEADER),w,-h,1,32,BI_RGB};
    void *pixels=nullptr;
    auto bmp=CreateDIBSection(dc,&info,DIB_RGB_COLORS,&pixels,nullptr,0);
    auto font=CreateFontW(-58,0,0,0,FW_BOLD,0,0,0,DEFAULT_CHARSET,0,0,ANTIALIASED_QUALITY,0,L"Arial");
    if (!dc || !bmp || !pixels || !font) return 2;
    auto oldBmp=SelectObject(dc,bmp),oldFont=SelectObject(dc,font);
    PatBlt(dc,0,0,w,h,BLACKNESS);
    SetBkMode(dc,TRANSPARENT);
    SetTextColor(dc,RGB(255,255,255));
    TextOutW(dc,42,7,L"BATTLE 123",10);
    GdiFlush();
    auto out=iidx::ocr_recognize_bgra(static_cast<uint8_t*>(pixels),w,h,w*4,false);
    SelectObject(dc,oldFont); SelectObject(dc,oldBmp);
    DeleteObject(font); DeleteObject(bmp); DeleteDC(dc);
    std::cout << iidx::ocr_join_lines(out) << '\n';
    return out.size()==1 && out[0].text.find("BATTLE")!=std::string::npos &&
        out[0].text.find("123")!=std::string::npos && out[0].confidence>0.45f &&
        out[0].y_center>.2f && out[0].y_center<.8f && out[0].x_min>.05f ? 0 : 3;
}
