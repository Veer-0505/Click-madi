#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
BIN_DIR="$ANDROID_DIR/bin"
GEN_DIR="$ANDROID_DIR/gen"
PLATFORM_JAR="/usr/lib/android-sdk/platforms/android-34/android.jar"
KEYSTORE="$ANDROID_DIR/clickmadi.keystore"
OUTPUT_APK="$ROOT_DIR/public/ClickMadi-Kiosk.apk"

rm -rf "$BIN_DIR"/* "$GEN_DIR"/*
mkdir -p "$BIN_DIR" "$GEN_DIR" "$ROOT_DIR/public/download"

echo "==> Generating R.java with aapt (targeting Android 14 API 34)..."
/usr/bin/aapt package -f -m -J "$GEN_DIR" -M "$ANDROID_DIR/AndroidManifest.xml" -S "$ANDROID_DIR/res" -I "$PLATFORM_JAR"

echo "==> Compiling Java sources with javac against Android 14 API 34..."
/usr/bin/javac -source 1.8 -target 1.8 -cp "$PLATFORM_JAR:$GEN_DIR" -d "$BIN_DIR" "$GEN_DIR/com/clickmadi/kiosk/R.java" "$ANDROID_DIR/src/com/clickmadi/kiosk/MainActivity.java"

echo "==> Converting classes to DEX with dalvik-exchange..."
/usr/bin/dalvik-exchange --dex --output="$BIN_DIR/classes.dex" "$BIN_DIR"

echo "==> Packaging base APK..."
/usr/bin/aapt package -f -M "$ANDROID_DIR/AndroidManifest.xml" -S "$ANDROID_DIR/res" -I "$PLATFORM_JAR" -F "$BIN_DIR/unaligned.apk"

echo "==> Adding classes.dex to APK..."
cd "$BIN_DIR"
/usr/bin/aapt add unaligned.apk classes.dex

echo "==> Zipaligning APK..."
/usr/bin/zipalign -v -p 4 "$BIN_DIR/unaligned.apk" "$BIN_DIR/aligned.apk"

echo "==> Signing APK with apksigner (v1, v2, v3 schemes)..."
/usr/bin/apksigner sign --ks "$KEYSTORE" --ks-pass pass:clickmadi123 --key-pass pass:clickmadi123 --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out "$OUTPUT_APK" "$BIN_DIR/aligned.apk"

cp "$OUTPUT_APK" "$ROOT_DIR/public/download/clickmadi.apk"
echo "==> Done! Output saved to $OUTPUT_APK"
