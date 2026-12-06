#!/usr/bin/env bash
# Builds the Android app for phones (arm64) in release mode and signs it, for installing by hand: copy the APK to the
# phone and open it (allow installs from that app once). Prints where the APK is.
#
# It is signed with this computer's Android debug key, so it installs over a build from `android.sh dev` or
# `android.sh build --debug` and keeps the app's data. That key is fine for your own phones, not for the Play Store or
# for handing out: those need a release key of your own, kept safe, since updates must be signed with the same key.
set -euo pipefail

cd "$(dirname "$0")/.."
version="$(node -p 'require("./package.json").version')"
scripts/android.sh build --apk --target aarch64

ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
[[ -z "${JAVA_HOME:-}" && -d "$HOME/Android/jdk" ]] && export JAVA_HOME="$HOME/Android/jdk"
[[ -n "${JAVA_HOME:-}" ]] && export PATH="$JAVA_HOME/bin:$PATH"

out=src-tauri/gen/android/app/build/outputs/apk/universal/release
apk="$out/Tuma-$version-android.apk"
"$tools/zipalign" -f -p 4 "$out/app-universal-release-unsigned.apk" "$out/aligned.apk"
"$tools/apksigner" sign --ks "$HOME/.android/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$apk" "$out/aligned.apk"
rm "$out/aligned.apk"
echo "$(pwd)/$apk"
