#!/bin/sh
set -eu

repo=https://github.com/GijsRommers/clickup-cli
if [ "$#" -gt 1 ]; then
  printf '%s\n' 'Usage: sh install.sh [vVERSION]' >&2
  exit 1
fi
if [ "$#" -eq 1 ]; then
  if ! printf '%s\n' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
    printf '%s\n' 'Expected a version such as v0.2.0.' >&2
    exit 1
  fi
  base="$repo/releases/download/$1"
else
  base="$repo/releases/latest/download"
fi

case "$(uname -s):$(uname -m)" in
  Darwin:arm64) target=darwin-arm64 ;;
  Darwin:x86_64) target=darwin-x64 ;;
  Linux:aarch64|Linux:arm64) target=linux-arm64 ;;
  Linux:x86_64) target=linux-x64 ;;
  *) printf '%s\n' 'Use a supported macOS or Linux machine, or download a Windows binary from GitHub Releases.' >&2; exit 1 ;;
esac

bin_dir=${CLICKUP_INSTALL_DIR:-"$HOME/.local/bin"}
mkdir -p "$bin_dir"
staging=$(mktemp -d "$bin_dir/.clickup-install.XXXXXX")
trap 'rm -rf "$staging"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
asset="clickup-$target"
curl --proto '=https' -fsSL "$base/$asset" -o "$staging/$asset"
curl --proto '=https' -fsSL "$base/SHA256SUMS" -o "$staging/SHA256SUMS"
(
  cd "$staging"
  awk -v asset="$asset" '$2 == asset { print; found = 1 } END { if (!found) exit 1 }' SHA256SUMS > asset.sha256
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c asset.sha256
  else
    shasum -a 256 -c asset.sha256
  fi
)
chmod 0755 "$staging/$asset"
case "$target" in darwin-*) /usr/bin/codesign --force --sign - "$staging/$asset" ;; esac
"$staging/$asset" --version
mv -f "$staging/$asset" "$bin_dir/clickup"
printf 'Installed ClickUp CLI to %s/clickup\n' "$bin_dir"
case ":$PATH:" in *":$bin_dir:"*) ;; *) printf 'Add %s to PATH to run clickup by name.\n' "$bin_dir" ;; esac
