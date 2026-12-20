#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
d=$(mktemp -d /tmp/iidx-tail-test.XXXXXX)
clang++ -O2 -std=c++17 -fobjc-arc -Isrc -framework Foundation -framework CoreGraphics -framework CoreText -framework ImageIO -framework Vision tests/tail.mm src/iidx_vision.cpp src/{select_overlay_macos,song_catalog_macos,ocr_apple_vision}.mm -o "$d/tail"
"$d/tail" "$d"
