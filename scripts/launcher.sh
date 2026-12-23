#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
contents='Open House.app/Contents'
mkdir -p "$contents/MacOS" "$contents/Resources"
cp src/macos/Info.plist "$contents/Info.plist"
cp design/tools/pack/resources/mac/icon.icns "$contents/Resources/icon.icns"
plutil -lint "$contents/Info.plist"
xcrun clang -fobjc-arc -mmacosx-version-min=13.0 -O2 -Wall -framework Cocoa \
  src/macos/launcher.m -o "$contents/MacOS/OpenHouseLauncher"
