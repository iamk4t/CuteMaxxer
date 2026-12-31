#!/bin/sh
set -eu

share="${XDG_DATA_HOME:-$HOME/.local/share}"
self="$(cd "$(dirname "$0")" && pwd -P)"
dir="${LMX_INSTALL_DIR:-$share/CuteMaxxer/app}"
if [ -z "${LMX_INSTALL_DIR:-}" ] && [ -x "$self/cutemaxxer" ]; then dir="$self"; fi
if [ ! -d "$dir" ] || [ -L "$dir" ] || [ ! -x "$dir/cutemaxxer" ] || [ -e "$dir/localmaxxer" ] ||
  ! grep -q '"productName"[[:space:]]*:[[:space:]]*"CuteMaxxer"' "$dir/resources/app/package.json"; then
  printf '%s is not a CuteMaxxer installation.\n' "$dir" >&2
  exit 1
fi

dir="$(cd "$dir" && pwd -P)"
for pid in $(pgrep -u "$(id -u)" -x cutemaxxer || true); do
  if [ "$(readlink "/proc/$pid/exe" 2>/dev/null || true)" = "$dir/cutemaxxer" ]; then
    printf 'Quit CuteMaxxer before uninstalling it.\n' >&2
    exit 1
  fi
done

rm -rf "$dir"
link="$HOME/.local/bin/cutemaxxer"
if [ -L "$link" ] && [ "$(readlink "$link")" = "$dir/cutemaxxer" ]; then rm "$link"; fi
desktop_exec="$(printf '%s' "$dir/cutemaxxer" | sed -e 's/\\/\\\\\\\\/g' -e 's/["`$]/\\\\&/g' -e 's/%/%%/g')"
entry="$share/applications/cutemaxxer.desktop"
desk="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
if grep -qxF "Exec=\"$desktop_exec\" %U" "$entry" 2>/dev/null; then
  rm -f "$entry" "$share/icons/hicolor/256x256/apps/cutemaxxer.png"
fi
desk="${desk:-$HOME/Desktop}"
if grep -qxF "Exec=\"$desktop_exec\" %U" "$desk/cutemaxxer.desktop" 2>/dev/null; then rm -f "$desk/cutemaxxer.desktop"; fi
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$share/applications" >/dev/null 2>&1 || true; fi
printf 'CuteMaxxer was removed. Chats, settings, and models were kept.\n'
