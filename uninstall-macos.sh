#!/bin/sh
set -eu

self="$(cd "$(dirname "$0")/../.." && pwd -P)"
app="${LMX_INSTALL_DIR:-/Applications/CuteMaxxer.app}"
if [ -z "${LMX_INSTALL_DIR:-}" ]; then
  if [ -x "$self/Contents/MacOS/CuteMaxxer" ]; then app="$self"
  elif [ ! -e "$app" ]; then app="$HOME/Applications/CuteMaxxer.app"; fi
fi
if [ -L "$app" ] || [ ! -x "$app/Contents/MacOS/CuteMaxxer" ]; then
  printf '%s is not a CuteMaxxer installation.\n' "$app" >&2
  exit 1
fi
case "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" in
  io.github.iamk4t.cutemaxxer|org.localmaxxer.app) ;;
  *) printf '%s is not a CuteMaxxer installation.\n' "$app" >&2; exit 1 ;;
esac
if pgrep -u "$(id -u)" -x CuteMaxxer >/dev/null 2>&1; then
  printf 'Quit CuteMaxxer before uninstalling it.\n' >&2
  exit 1
fi
rm -rf "$app"
printf 'CuteMaxxer was removed. Chats, settings, and models were kept.\n'
