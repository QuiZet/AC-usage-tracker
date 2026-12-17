#!/usr/bin/env bash
# Finishes the macOS build (run on a Mac, after `electron-builder --mac --universal --dir`):
#   1. builds the WidgetKit extension with Xcode
#   2. embeds it in Headroom.app/Contents/PlugIns
#   3. ad-hoc signs everything (no Apple Developer account involved)
#   4. wraps the app in a drag-to-Applications .dmg
#
# Requires Xcode and XcodeGen (`brew install xcodegen`).
set -euo pipefail

cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
APP="dist/mac-universal/Headroom.app"
APPEX="macos-widget/build/Release/HeadroomWidget.appex"

[ -d "$APP" ] || { echo "error: $APP not found. Run electron-builder --mac --universal --dir first." >&2; exit 1; }

echo "==> Building the widget extension"
(
  cd macos-widget
  xcodegen generate --quiet
  xcodebuild -project HeadroomWidget.xcodeproj -target HeadroomWidget -configuration Release \
    ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO \
    MARKETING_VERSION="$VERSION" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    SYMROOT="$PWD/build" build | tail -n 3
)
[ -d "$APPEX" ] || { echo "error: widget build produced no .appex" >&2; exit 1; }

echo "==> Embedding the widget"
mkdir -p "$APP/Contents/PlugIns"
rm -rf "$APP/Contents/PlugIns/HeadroomWidget.appex"
cp -R "$APPEX" "$APP/Contents/PlugIns/"

echo "==> Ad-hoc signing"
# Inside out: everything first, then the widget again with its sandbox
# entitlements (macOS will not load an unsandboxed widget; --deep would strip
# them), then the outer app so its seal covers the final widget.
codesign --force --deep --sign - "$APP"
codesign --force --sign - --entitlements macos-widget/HeadroomWidget.entitlements "$APP/Contents/PlugIns/HeadroomWidget.appex"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"

echo "==> Creating the disk image"
STAGE=$(mktemp -d)
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
DMG="dist/Headroom-$VERSION-mac.dmg"
rm -f "$DMG"
hdiutil create -volname "Headroom" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"
echo "==> $DMG"
