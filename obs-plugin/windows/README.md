# Windows x64 native target (development, not a published DLL)

Run from the obs-plugin directory of the full checkout. Use Windows x64,
Visual Studio 2022 x64 Developer PowerShell with Desktop C++ and Windows SDK,
CMake 3.24+ on PATH, bootstrapped Microsoft vcpkg (VCPKG_ROOT), and the x64
**OBS Studio 33.0.3 development install prefix** with libobsConfig.cmake, headers,
import library and required CMake dependencies. Build it from the 33.0.3 OBS
source tag with the official build prerequisites; the OBS release installer or
portable runtime ZIP is not a development SDK. See https://github.com/obsproject/obs-plugintemplate
and https://github.com/obsproject/obs-studio for OBS build dependencies.

Use official https://github.com/tesseract-ocr/tessdata_fast model files:
put eng.traineddata, jpn.traineddata and LICENSE together on a local ASCII
path; do not use Git LFS pointers or HTML downloads. English and Japanese
models load locally once per source worker. No Windows language pack, MSIX
identity or remote OCR service is needed. Keep the staging path ASCII too.

    .\build_windows.ps1 -ObsSdk C:\dev\obs33-sdk -Tessdata C:\dev\tessdata_fast

The first build uses vcpkg to obtain static-md json-c 0.19 or newer, Tesseract and their
dependencies. Record the vcpkg revision, OBS SDK revision and model hashes
for release reproduction. CTest uses the checkout's real song catalog for
the deterministic plate transition test and rasterizes a BATTLE line for a
local OCR sanity test. No API connection or score upload in these tests.
The script checks OBS exports, prints DLL imports and SHA256, and stages
a fresh iidx-dog-tracker/iidx-dog-tracker.dll plus data/tessdata
and dependency notices. It does NOT install, publish, or launch OBS.

Before distribution, audit imports (including matching x64 MSVC runtime)
and licenses, then validate in an isolated Windows OBS 33 profile. For a normal install, the DLL belongs at
`%ProgramData%/obs-studio/plugins/iidx-dog-tracker/iidx-dog-tracker.dll`,
with sibling `data/`. For portable OBS, use
`<OBS root>/plugins/iidx-dog-tracker/iidx-dog-tracker.dll`, also with
sibling `data/`; portable launches ignore the ProgramData folder.
See https://obsproject.com/kb/legacy-plugin-developer-info.
Keep API token blank, block outbound POSTs and use a local fixture server
for catalog/tier GETs during replay. Check SELECT A10 to H7, animated lights,
both player sides, BATTLE near-end and shutter black transitions, rising
MIR/RAN and AUTO-SCRATCH, 250ms skips, first DP frame, normal RESULT and a
second song. Check DB? review-only files under %LOCALAPPDATA%\iidx-dog-tracker\pending.
Test source recreation and OBS shutdown. Measure actual accuracy and worker
latency; identical Apple Vision and Tesseract results are not guaranteed.

Cross-check scope so far: GCC 14 MinGW x64 object compilation using Debian
libobs 30 headers and Tesseract 5/json-c headers, not MSVC linking with
OBS 33. This is not a Windows runtime or binary release test.
