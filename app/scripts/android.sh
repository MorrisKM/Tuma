#!/usr/bin/env bash
# Runs `tauri android ...` (init, dev, build) with what the Rust build needs on top of Tauri's own setup: the QuickJS
# bindings (rquickjs) are generated with bindgen for Android, which needs libclang and the NDK's headers.
#
#   ANDROID_HOME   the Android SDK (default ~/Android/Sdk)
#   NDK_HOME       the NDK (default: the newest under $ANDROID_HOME/ndk)
#   JAVA_HOME      a JDK 17 (default ~/Android/jdk when it exists)
#   LIBCLANG_PATH  the folder with libclang.so (default /usr/lib/x86_64-linux-gnu)
set -euo pipefail

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export NDK_HOME="${NDK_HOME:-$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)}"
if [[ -z "${JAVA_HOME:-}" && -d "$HOME/Android/jdk" ]]; then
  export JAVA_HOME="$HOME/Android/jdk"
fi
[[ -n "${JAVA_HOME:-}" ]] && export PATH="$JAVA_HOME/bin:$PATH"
export LIBCLANG_PATH="${LIBCLANG_PATH:-/usr/lib/x86_64-linux-gnu}"

prebuilt="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64"
clang_include="$(ls -d "$prebuilt"/lib/clang/*/include | sort -V | tail -1)"
for target in aarch64_linux_android armv7_linux_androideabi i686_linux_android x86_64_linux_android; do
  export "BINDGEN_EXTRA_CLANG_ARGS_$target=--sysroot=$prebuilt/sysroot -isystem $clang_include"
done

cd "$(dirname "$0")/.."
exec pnpm tauri android "$@"
