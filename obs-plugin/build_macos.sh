#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="$DIR/build"
BUNDLE="$BUILD_DIR/iidx-dog-tracker.plugin"
OBS_FW="/Applications/OBS.app/Contents/Frameworks"

mkdir -p "$BUNDLE/Contents/MacOS" "$BUNDLE/Contents/Resources"

COMMON_FLAGS=(
  -std=c++17
  -O2
  -fobjc-arc
  -arch arm64
  -Wall -Wextra -Wno-unused-parameter
)

echo "[1/3] Compiling native OBS plugin bundle (arm64 + Apple Vision)..."
clang++ "${COMMON_FLAGS[@]}" \
  -bundle \
  -fvisibility=hidden \
  -F "$OBS_FW" \
  -framework libobs \
  -framework Foundation \
  -framework Vision \
  -framework CoreGraphics \
  -framework CoreText \
  -Wl,-rpath,@executable_path/../Frameworks \
  -o "$BUNDLE/Contents/MacOS/iidx-dog-tracker" \
  "$DIR/src/plugin_main.cpp" \
  "$DIR/src/iidx_vision.cpp" \
  "$DIR/src/select_overlay_macos.mm" \
  "$DIR/src/song_catalog_macos.mm" \
  "$DIR/src/ocr_apple_vision.mm" \
  "$DIR/src/http_client_macos.mm"

cat > "$BUNDLE/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>IIDXDOG Battle Tracker</string>
  <key>CFBundleExecutable</key>
  <string>iidx-dog-tracker</string>
  <key>CFBundleIdentifier</key>
  <string>dog.iidx.obs-tracker</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>iidx-dog-tracker</string>
  <key>CFBundlePackageType</key>
  <string>BNDL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.0.5</string>
  <key>CFBundleVersion</key>
  <string>1</string>
</dict>
</plist>
EOF

codesign --force --deep --sign - "$BUNDLE" >/dev/null 2>&1 || true
echo "    Built: $BUNDLE"

echo "[2/3] Compiling standalone CLI verifier (test_iidx_vision)..."
clang++ "${COMMON_FLAGS[@]}" \
  -framework Foundation \
  -framework Vision \
  -framework CoreGraphics \
  -framework CoreText \
  -framework ImageIO \
  -o "$BUILD_DIR/test_iidx_vision" \
  "$DIR/src/test_cli.mm" \
  "$DIR/src/iidx_vision.cpp" \
  "$DIR/src/select_overlay_macos.mm" \
  "$DIR/src/song_catalog_macos.mm" \
  "$DIR/src/ocr_apple_vision.mm"
echo "    Built: $BUILD_DIR/test_iidx_vision"

if [[ "${1:-}" == "--install" ]]; then
  DEST="$HOME/Library/Application Support/obs-studio/plugins/iidx-dog-tracker.plugin"
  echo "[3/3] Installing plugin into $DEST ..."
  rm -rf "$DEST"
  cp -R "$BUNDLE" "$DEST"
  echo "    Installed! Restart OBS Studio and add source: 'IIDXDOG 自动推分器'."
else
  echo "[3/3] Done! Run './build_macos.sh --install' to install into OBS Studio."
fi
