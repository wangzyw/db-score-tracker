cmake_minimum_required(VERSION 3.20)
project(iidx-dog-tracker VERSION 0.0.5 LANGUAGES CXX)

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
elseif(WIN32)
  enable_language(RC)
  if(NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8 OR NOT CMAKE_GENERATOR_PLATFORM STREQUAL "x64")
    message(FATAL_ERROR "Use Visual Studio 2022 with -A x64")
  endif()
  set(IIDX_TESSDATA_DIR "" CACHE PATH "Directory containing eng/jpn.traineddata")
  foreach(lang eng jpn)
    if(NOT EXISTS "${IIDX_TESSDATA_DIR}/${lang}.traineddata")
      message(FATAL_ERROR "Missing ${lang}.traineddata in IIDX_TESSDATA_DIR")
    endif()
  endforeach()
  find_package(libobs 33.0.3 CONFIG REQUIRED)
  find_package(Tesseract 5 CONFIG REQUIRED)
  # json-c 0.18 strict mode rejects valid non-ASCII string bytes (upstream #875).
  find_package(json-c 0.19 CONFIG REQUIRED)
  set(json_target json-c::json-c)
  if(TARGET json-c::json-c-static)
    set(json_target json-c::json-c-static)
  endif()
  add_compile_options(/utf-8 /EHsc /W4)
  add_library(wheel STATIC src/catalog_windows.cpp src/select_overlay_windows.cpp)
  target_include_directories(wheel PUBLIC src)
  target_link_libraries(wheel PUBLIC ${json_target} gdiplus)
  add_library(ocr STATIC src/ocr_windows.cpp)
  target_include_directories(ocr PUBLIC src)
  target_link_libraries(ocr PUBLIC Tesseract::libtesseract)
  add_library(iidx-dog-tracker MODULE src/plugin_main.cpp src/iidx_vision.cpp src/http_client_windows.cpp windows/version.rc)
  target_link_libraries(iidx-dog-tracker PRIVATE OBS::libobs wheel ocr winhttp shell32 ole32 uuid)
  install(TARGETS iidx-dog-tracker RUNTIME DESTINATION . LIBRARY DESTINATION .)
  install(FILES "${IIDX_TESSDATA_DIR}/eng.traineddata" "${IIDX_TESSDATA_DIR}/jpn.traineddata" DESTINATION data/tessdata)
  enable_testing()
  add_executable(check_wheel tests/windows_plate.cpp)
  target_compile_options(check_wheel PRIVATE /UNDEBUG)
  target_link_libraries(check_wheel PRIVATE wheel)
  add_test(NAME wheel COMMAND check_wheel WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}")
  add_executable(check_catalog tests/windows_catalog.cpp)
  target_link_libraries(check_catalog PRIVATE wheel)
  add_test(NAME catalog COMMAND check_catalog "${CMAKE_CURRENT_SOURCE_DIR}/../server/static/ocr/iidx_database.json")
  add_executable(check_play_side tests/play_side.cpp src/iidx_vision.cpp)
  target_link_libraries(check_play_side PRIVATE wheel)
  add_test(NAME play_side COMMAND check_play_side)
  add_executable(check_ocr tests/windows_ocr.cpp)
  target_link_libraries(check_ocr PRIVATE ocr gdi32)
  add_test(NAME ocr COMMAND check_ocr "${IIDX_TESSDATA_DIR}")
else()
  message(FATAL_ERROR "Only macOS and Windows x64 are supported")
endif()
