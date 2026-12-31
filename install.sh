#!/bin/sh
set -eu

REPO="${LMX_REPO:-iamk4t/CuteMaxxer}"
SOURCE_REF="${LMX_SOURCE_REF:-HEAD}"
BASE="${LMX_BASE_URL:-https://github.com/$REPO/releases/latest/download}"
GLSLANG_VERSION=16.6.0
NODE_VERSION=26.15.0
PAYLOAD_BYTES=0
PAYLOAD_SHA256=

say() { printf '  %s\n' "$*"; }
note() { printf '  \033[2m%s\033[0m\n' "$*"; }
warn() { printf '  \033[33m%s\033[0m\n' "$*"; }
die() { printf '\n  \033[31m%s\033[0m\n\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
fetch() {
  if have curl; then curl -fsSL --retry 3 -o "$2" "$1"
  elif have wget; then wget -q -O "$2" "$1"
  else die "Please install curl first."; fi
}
sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
ask() {
  ( exec </dev/tty ) 2>/dev/null || return 1
  printf '  %s [Y/n] ' "$1" >/dev/tty
  read -r a </dev/tty || return 1
  case "$a" in n*|N*) return 1 ;; *) return 0 ;; esac
}

build_from_source() {
  have unzip || die "Building from source needs unzip. Install it (for example: sudo apt install unzip) and run this again."
  if ! have cc && ! have gcc; then
    die "Building from source needs a C toolchain. Install it and run this again:
    Ubuntu/Debian: sudo apt install build-essential
    Fedora:        sudo dnf install gcc
    Arch:          sudo pacman -S base-devel"
  fi
  tools="$tmp/tools"
  mkdir -p "$tools"

  if ! have cargo; then
    if [ -x "$HOME/.cargo/bin/cargo" ]; then
      PATH="$HOME/.cargo/bin:$PATH"
    else
      say "Installing Rust (rustup)..."
      fetch https://sh.rustup.rs "$tmp/rustup.sh"
      sh "$tmp/rustup.sh" -y --profile minimal --no-modify-path >/dev/null 2>&1
      PATH="$HOME/.cargo/bin:$PATH"
    fi
  fi

  if ! have node || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 18 ]; then
    say "Downloading Node.js $NODE_VERSION for the build..."
    n="node-v$NODE_VERSION-linux-x64"
    fetch "https://nodejs.org/dist/v$NODE_VERSION/$n.tar.gz" "$tmp/node.tgz"
    fetch "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" "$tmp/node.sums"
    [ "$(sha256_of "$tmp/node.tgz")" = "$(grep " $n.tar.gz\$" "$tmp/node.sums" | cut -d' ' -f1)" ] || die "The Node.js download failed its checksum."
    mkdir -p "$tools/node"
    tar -xzf "$tmp/node.tgz" -C "$tools/node" --strip-components=1
    PATH="$tools/node/bin:$PATH"
  fi

  g="${LMX_GLSLANG:-}"
  if [ -z "$g" ]; then
    say "Downloading glslang $GLSLANG_VERSION for the build..."
    gf="glslang-$GLSLANG_VERSION-linux-x86_64-release.tar.gz"; gs=2c34071f56ecf39d16233294d3739cf43f981fd39080f2fd9dccb782101191ce
    fetch "https://github.com/KhronosGroup/glslang/releases/download/$GLSLANG_VERSION/$gf" "$tmp/glslang.tgz"
    [ "$(sha256_of "$tmp/glslang.tgz")" = "$gs" ] || die "The glslang download failed its checksum."
    mkdir -p "$tools/glslang"
    tar -xzf "$tmp/glslang.tgz" -C "$tools/glslang"
    g="$tools/glslang/bin/glslang"
  fi
  LMX_GLSLANG="$g"
  export PATH LMX_GLSLANG

  if [ -n "${LMX_SRC:-}" ]; then
    src="$LMX_SRC"
  else
    say "Downloading the source..."
    fetch "https://api.github.com/repos/$REPO/tarball/${LMX_BRANCH:-$SOURCE_REF}" "$tmp/src.tgz" || die "Could not download the source from https://github.com/$REPO"
    mkdir -p "$tmp/src"
    tar -xzf "$tmp/src.tgz" -C "$tmp/src" --strip-components=1
    src="$tmp/src"
  fi
  say "Building CuteMaxxer. This takes a few minutes..."
  if ! LMX_ROOT="$src" LMX_OUT="$tmp/out" bash "$src/scripts/package-linux.sh" >"$tmp/build.log" 2>&1; then
    tail -40 "$tmp/build.log" >&2
    die "The build failed (the end of its log is above)."
  fi
  cp "$tmp/out/$asset" "$pkg"
  built=1
}

install_linux() {
  share="${XDG_DATA_HOME:-$HOME/.local/share}"
  dir="${LMX_INSTALL_DIR:-$share/CuteMaxxer/app}"
  bin="$HOME/.local/bin"
  say "Unpacking..."
  mkdir -p "$tmp/x"
  tar -xzf "$pkg" -C "$tmp/x"
  [ -x "$tmp/x/CuteMaxxer/cutemaxxer" ] || die "The download does not look like a CuteMaxxer build."
  if ! "$tmp/x/CuteMaxxer/resources/engine/lmx-engine" simulate 6.8 16 272 45 13 >/dev/null 2>"$tmp/eng.err"; then
    die "The CuteMaxxer engine cannot run on this Linux: $(head -1 "$tmp/eng.err")
  Update your distribution, or build from source with: curl -fsSL https://raw.githubusercontent.com/$REPO/$SOURCE_REF/install.sh | LMX_FROM_SOURCE=1 sh"
  fi
  case "$dir" in /*) ;; *) dir="$PWD/$dir" ;; esac
  case "${dir##*/}" in ''|.|..) die "Pick a dedicated installation folder with LMX_INSTALL_DIR." ;; esac
  [ ! -L "$dir" ] || die "$dir is a symbolic link. Choose a dedicated folder."
  if [ -e "$dir" ]; then
    [ -d "$dir" ] || die "$dir is not a directory."
    if [ -n "$(ls -A "$dir")" ]; then
      [ -x "$dir/cutemaxxer" ] && [ ! -e "$dir/localmaxxer" ] &&
        grep -q '"productName"[[:space:]]*:[[:space:]]*"CuteMaxxer"' "$dir/resources/app/package.json" ||
        die "$dir is not a CuteMaxxer install. Choose a dedicated folder."
    fi
  fi
  mkdir -p "$(dirname "$dir")"
  dir="$(cd -P "$(dirname "$dir")" && pwd)/${dir##*/}"
  for pid in $(pgrep -u "$(id -u)" -x cutemaxxer || true); do
    [ "$(readlink "/proc/$pid/exe" 2>/dev/null || true)" != "$dir/cutemaxxer" ] || die "Quit CuteMaxxer before updating it."
  done
  swap="$(mktemp -d "$(dirname "$dir")/.cutemaxxer-install.XXXXXX")"
  mv "$tmp/x/CuteMaxxer" "$swap/app" || die "Could not stage CuteMaxxer in $swap."
  if [ -e "$dir" ]; then mv "$dir" "$swap/previous"; fi
  if ! mv "$swap/app" "$dir"; then
    [ ! -e "$swap/previous" ] || mv "$swap/previous" "$dir" || die "The previous install is still in $swap/previous."
    die "Could not install to $dir."
  fi
  rm -rf "$swap"

  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
    prof=/etc/apparmor.d/cutemaxxer
    if [ -f "$prof" ] && grep -qF "\"$dir/cutemaxxer\"" "$prof"; then
      :
    elif [ ! -e "$prof" ] && [ -z "${LMX_NO_SUDO:-}" ] && have sudo && { [ -x /usr/sbin/apparmor_parser ] || [ -x /sbin/apparmor_parser ]; } \
      && ! printf '%s' "$dir" | grep -q '[^[:alnum:]_./ -]' \
      && say "Your Linux blocks app sandboxes unless AppArmor has a rule for the app (VS Code and Chrome use the same rule)." \
      && ask "Add that rule for CuteMaxxer now? It asks for your password once."; then
      printf 'abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile cutemaxxer "%s/cutemaxxer" flags=(unconfined) {\n  userns,\n\n  include if exists <local/cutemaxxer>\n}\n' "$dir" >"$tmp/aa"
      if sudo install -m 644 "$tmp/aa" "$prof" && sudo apparmor_parser -r "$prof"; then
        say "Added the AppArmor rule."
      else
        warn "Could not enable the AppArmor rule. CuteMaxxer may be unable to start until it is configured."
      fi
    else
      warn "CuteMaxxer may need its own AppArmor rule to start with the sandbox enabled."
    fi
  fi

  mkdir -p "$bin"
  if [ -L "$bin/cutemaxxer" ] && [ "$(readlink "$bin/cutemaxxer")" = localmaxxer ]; then
    rm "$bin/cutemaxxer"
  fi
  if [ ! -e "$bin/cutemaxxer" ] && [ ! -L "$bin/cutemaxxer" ]; then ln -s "$dir/cutemaxxer" "$bin/cutemaxxer"; fi
  icons="$share/icons/hicolor/256x256/apps"
  apps="$share/applications"
  mkdir -p "$icons" "$apps"
  install -m 644 "$dir/resources/app/assets/icon.png" "$tmp/cutemaxxer.png"
  rm -f "$icons/cutemaxxer.png" "$apps/cutemaxxer.desktop"
  mv "$tmp/cutemaxxer.png" "$icons/cutemaxxer.png"
  desktop_exec="$(printf '%s' "$dir/cutemaxxer" | sed -e 's/\\/\\\\\\\\/g' -e 's/["`$]/\\\\&/g' -e 's/%/%%/g')"
  cat >"$apps/cutemaxxer.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=CuteMaxxer
GenericName=Local AI
Comment=Fast local AI for 8 GB GPUs
Exec="$desktop_exec" %U
Icon=cutemaxxer
Terminal=false
Categories=Development;Utility;
StartupWMClass=CuteMaxxer
EOF
  have update-desktop-database && update-desktop-database "$apps" >/dev/null 2>&1 || true
  desk="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  [ -n "$desk" ] || desk="$HOME/Desktop"
  if [ -d "$desk" ] && [ "$desk" != "$HOME" ]; then
    rm -f "$desk/cutemaxxer.desktop"
    install -m 755 "$apps/cutemaxxer.desktop" "$desk/cutemaxxer.desktop"
    have gio && gio set "$desk/cutemaxxer.desktop" metadata::trusted true >/dev/null 2>&1 || true
  fi
  say "Added CuteMaxxer to the app menu and the desktop."

  missing="$(ldd "$dir/cutemaxxer" 2>/dev/null | awk '/not found/{print $1}' | tr '\n' ' ')"
  if [ -n "$missing" ]; then
    warn "Some system libraries the app needs are missing: $missing"
    warn "Install them with your package manager (they come with any desktop Linux)."
  fi

  echo
  printf '  \033[32mInstalled to %s\033[0m\n' "$dir"
  say "Open it from the app menu, the desktop icon, or the cutemaxxer command."
  case ":$PATH:" in *":$bin:"*) ;; *) note "(~/.local/bin is not on your PATH yet; it will be after you log in again.)" ;; esac
  say "Uninstall any time with: sh \"$dir/uninstall.sh\""
  echo
  if [ -z "${LMX_NO_LAUNCH:-}" ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
    say "Opening CuteMaxxer..."
    (cd "$HOME" && nohup "$dir/cutemaxxer" ${DISPLAY:+--ozone-platform=x11} >/dev/null 2>&1 &)
  fi
}

install_macos() {
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then chip=arm64; kind="Apple Silicon"; else chip=x64; kind="an Intel processor"; fi
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || die "CuteMaxxer needs macOS 13 or newer. Update macOS, then try again."
  say "Detected a Mac with $kind."
  tmp="$(mktemp -d)"
  trap 'hdiutil detach -quiet "$tmp/vol" 2>/dev/null; rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM
  asset="CuteMaxxer-macos-$chip.dmg"
  pkg="$tmp/$asset"
  if [ -n "${LMX_DMG:-}" ]; then
    [ -f "$LMX_DMG" ] || die "$LMX_DMG does not exist."
    cp "$LMX_DMG" "$pkg"
    if [ -f "$LMX_DMG.sha256" ]; then cp "$LMX_DMG.sha256" "$tmp/sum"; fi
  else
    say "Downloading the latest release..."
    fetch "$BASE/$asset" "$pkg" || die "Could not download CuteMaxxer. Check your connection, then try again."
    fetch "$BASE/$asset.sha256" "$tmp/sum" || die "Could not download the checksum. Nothing was installed."
    [ -s "$tmp/sum" ] || die "Missing checksum. Nothing was installed."
  fi
  if [ -f "$tmp/sum" ]; then
    [ "$(sha256_of "$pkg")" = "$(cut -d' ' -f1 "$tmp/sum")" ] || die "The download does not match its SHA-256 checksum. Nothing was installed."
    say "Checksum verified."
  fi
  mkdir -p "$tmp/vol"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$tmp/vol" "$pkg" || die "The download could not be opened."
  ours() {
    [ ! -L "$1" ] && [ -x "$1/Contents/MacOS/CuteMaxxer" ] || return 1
    case "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null)" in
      io.github.iamk4t.cutemaxxer|org.localmaxxer.app) return 0 ;;
    esac
    return 1
  }
  ours "$tmp/vol/CuteMaxxer.app" || die "The download does not look like CuteMaxxer."
  codesign --verify --deep --strict "$tmp/vol/CuteMaxxer.app" || die "The app's signature did not verify."
  dest="${LMX_INSTALL_DIR:-/Applications/CuteMaxxer.app}"
  if [ -z "${LMX_INSTALL_DIR:-}" ] && [ ! -w /Applications ]; then dest="$HOME/Applications/CuteMaxxer.app"; fi
  case "$dest" in /*) ;; *) dest="$PWD/$dest" ;; esac
  case "${dest##*/}" in *.app) ;; *) die "Pick a destination ending in .app with LMX_INSTALL_DIR." ;; esac
  mkdir -p "$(dirname "$dest")"
  if { [ -e "$dest" ] || [ -L "$dest" ]; } && ! ours "$dest"; then die "$dest already exists and is not CuteMaxxer. Choose a different folder."; fi
  say "Installing..."
  if [ -e "$dest" ] && pgrep -u "$(id -u)" -x CuteMaxxer >/dev/null 2>&1; then die "Quit CuteMaxxer before updating it."; fi
  swap="$(mktemp -d "$(dirname "$dest")/.cutemaxxer-install.XXXXXX")"
  ditto "$tmp/vol/CuteMaxxer.app" "$swap/CuteMaxxer.app" || die "Could not stage CuteMaxxer in $swap."
  if [ -e "$dest" ]; then mv "$dest" "$swap/previous.app"; fi
  if ! mv "$swap/CuteMaxxer.app" "$dest"; then
    [ ! -e "$swap/previous.app" ] || mv "$swap/previous.app" "$dest" || die "The previous install is still in $swap/previous.app."
    die "Could not write to $(dirname "$dest")."
  fi
  rm -rf "$swap"
  echo
  printf '  \033[32mInstalled to %s\033[0m\n' "$dest"
  say "Uninstall any time with: bash \"$dest/Contents/Resources/uninstall.sh\""
  echo
  if [ -z "${LMX_NO_LAUNCH:-}" ]; then
    say "Opening CuteMaxxer..."
    open "$dest" || true
  fi
}

printf '\n  \033[95mCuteMaxxer\033[0m  fast local AI for 8 GB GPUs\n\n'

os="$(uname -s)"
arch="$(uname -m)"
case "$arch" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; esac
case "$os" in
  Linux) ;;
  Darwin)
    install_macos
    exit 0 ;;
  *) die "This installer is for Linux. On Windows, run this in PowerShell:
    irm https://raw.githubusercontent.com/$REPO/$SOURCE_REF/install.ps1 | iex" ;;
esac
asset="CuteMaxxer-linux-$arch.tar.gz"
say "Detected Linux ($arch)."

if [ "$arch" != x64 ] && [ -z "${LMX_TARBALL:-}" ]; then
  die "ARM Linux is not supported yet: CuteMaxxer's engine currently needs an Intel or AMD x86-64 CPU with AVX2."
fi

grep -qw avx2 /proc/cpuinfo || die "Your CPU has no AVX2. CuteMaxxer needs an Intel Core 4th gen (Haswell) or newer, or any AMD Ryzen."
glibc="$(ldd --version 2>&1 | head -1 | grep -oE '[0-9]+\.[0-9]+$' || true)"
[ -n "$glibc" ] || die "CuteMaxxer needs a glibc-based Linux (Ubuntu, Debian, Fedora, Arch, openSUSE and most others). Alpine is not supported."
if [ "$(printf '%s\n2.35\n' "$glibc" | sort -V | head -1)" != 2.35 ]; then
  die "Your Linux is too old (glibc $glibc). CuteMaxxer needs glibc 2.35 or newer: Ubuntu 22.04+, Debian 12+, Fedora 36+."
fi
vk=no
for d in /usr/lib/x86_64-linux-gnu /usr/lib64 /usr/lib /lib/x86_64-linux-gnu; do
  if [ -e "$d/libvulkan.so.1" ]; then vk=yes; fi
done
icd=no
for d in /usr/share/vulkan/icd.d /etc/vulkan/icd.d /usr/local/share/vulkan/icd.d; do
  if ls "$d"/*.json >/dev/null 2>&1; then icd=yes; fi
done
if [ "$vk" = no ] || [ "$icd" = no ]; then
  warn "No Vulkan driver found. CuteMaxxer needs one to use your GPU. Install it with:"
  if have apt-get; then warn "  sudo apt install libvulkan1 mesa-vulkan-drivers"
  elif have dnf; then warn "  sudo dnf install vulkan-loader mesa-vulkan-drivers"
  elif have pacman; then warn "  sudo pacman -S vulkan-icd-loader vulkan-radeon   (Intel: vulkan-intel)"
  elif have zypper; then warn "  sudo zypper install libvulkan1 libvulkan_radeon"
  fi
  note "NVIDIA cards get Vulkan from NVIDIA's own driver."
fi

tmp="$(mktemp -d 2>/dev/null || mktemp -d -t lmx)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT TERM
pkg="$tmp/$asset"
want=""
built=""
local_pkg=""
self_pkg=""
if [ -n "${LMX_TARBALL:-}" ]; then
  [ -f "$LMX_TARBALL" ] || die "$LMX_TARBALL does not exist."
  cp "$LMX_TARBALL" "$pkg"
  if [ -f "$LMX_TARBALL.sha256" ]; then want="$(cut -d' ' -f1 "$LMX_TARBALL.sha256")"; fi
  local_pkg=1
  say "Installing from $LMX_TARBALL"
elif [ "$PAYLOAD_BYTES" -gt 0 ] && [ -z "${LMX_FROM_SOURCE:-}" ]; then
  [ -f "$0" ] || die "Run this installer with: sh CuteMaxxer-linux-x64.run"
  [ "$(wc -c <"$0")" -gt "$PAYLOAD_BYTES" ] || die "This installer file is incomplete. Download it again."
  say "Checking the installer file..."
  tail -c "$PAYLOAD_BYTES" "$0" >"$pkg"
  [ "$(sha256_of "$pkg")" = "$PAYLOAD_SHA256" ] || die "This installer file is damaged or incomplete. Download it again."
  self_pkg=1
elif [ -z "${LMX_FROM_SOURCE:-}" ] && say "Downloading the latest release..." && fetch "$BASE/$asset" "$pkg" 2>/dev/null; then
  fetch "$BASE/$asset.sha256" "$tmp/sum" || die "Could not download the checksum. Nothing was installed."
  want="$(cut -d' ' -f1 "$tmp/sum")"
  [ -n "$want" ] || die "Missing checksum. Nothing was installed."
else
  if [ -z "${LMX_FROM_SOURCE:-}" ]; then say "There is no ready-made build for this computer yet, so it will be built from source."; fi
  build_from_source
fi
if [ -n "$want" ]; then
  [ "$(sha256_of "$pkg")" = "$want" ] || die "The download does not match its SHA-256 checksum. Nothing was installed."
  say "Checksum verified."
elif [ -n "$self_pkg" ]; then
  say "Installer file verified."
elif [ -n "$local_pkg" ]; then
  note "No $asset.sha256 next to it, so it was not checked against a checksum."
elif [ -z "$built" ]; then
  note "This release has no published checksum, so it was not verified."
fi

install_linux
exit 0
