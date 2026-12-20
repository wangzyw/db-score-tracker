cmake_minimum_required(VERSION 3.20)
project(iidx-dog-tracker VERSION 1.0.0 LANGUAGES CXX OBJCXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(APPLE)
  enable_language(OBJCXX)
  set(CMAKE_OBJCXX_STANDARD 17)
  set(OBS_FRAMEWORK_DIR "/Applications/OBS.app/Contents/Frameworks" CACHE PATH "Path to OBS.app Frameworks")
  add_library(iidx-dog-tracker MODULE
    src/plugin_main.cpp
    src/iidx_vision.cpp
    src/song_catalog_macos.mm
    src/select_overlay_macos.mm
    src/ocr_apple_vision.mm
    src/http_client_macos.mm
  )
  set_target_properties(iidx-dog-tracker PROPERTIES
    BUNDLE TRUE
    BUNDLE_EXTENSION "plugin"
    CXX_VISIBILITY_PRESET hidden
  )
  target_compile_options(iidx-dog-tracker PRIVATE -fobjc-arc)
  target_link_options(iidx-dog-tracker PRIVATE -F "${OBS_FRAMEWORK_DIR}")
  target_link_libraries(iidx-dog-tracker PRIVATE
    "-framework libobs"
    "-framework Foundation"
    "-framework Vision"
    "-framework CoreGraphics"
    "-framework CoreText"
  )
endif()
