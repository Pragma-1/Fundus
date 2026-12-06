#!/bin/sh
# Installs the Trivy version this repository is checked with (CI and the pre-push hook), after
# checking the download against its pinned SHA-256. Linux and macOS, x86-64 and ARM64.
#   sh scripts/install-trivy.sh [folder]      (default /usr/local/bin; sudo if it isn't writable)
# VS Code as a Flatpak doesn't see /usr/local/bin: there, use ~/.local/bin (the hook looks there).
# The checksums are those of the release's trivy_<version>_checksums.txt, whose signature was
# verified with Sigstore (identity: the release workflow of aquasecurity/trivy at that tag) before
# they were pinned here. To move to a newer release, do the same and change all five lines below.
set -eu

VERSION=0.77.0
case "$(uname -s)-$(uname -m)" in
Linux-x86_64 | Linux-amd64)
  asset=Linux-64bit.tar.gz
  sum=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
  ;;
Linux-aarch64 | Linux-arm64)
  asset=Linux-ARM64.tar.gz
  sum=fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595
  ;;
Darwin-x86_64)
  asset=macOS-64bit.tar.gz
  sum=80418b41b3371b2013a28d438f6051e0d430ba6619a71efb4bcb423b367fdfd7
  ;;
Darwin-arm64)
  asset=macOS-ARM64.tar.gz
  sum=83a0ed9b360e31c07b9bdfed3dadea01136f83fbe3b7f6f57112b2aa033783c5
  ;;
*)
  echo "No pinned Trivy build for $(uname -s) $(uname -m); see https://trivy.dev/latest/getting-started/installation/" >&2
  exit 1
  ;;
esac

dest=${1:-/usr/local/bin}
# a folder of your own (~/.local/bin) is created as you; a system folder with sudo
if [ ! -d "$dest" ]; then
  mkdir -p "$dest" 2>/dev/null || sudo mkdir -p "$dest"
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
url="https://github.com/aquasecurity/trivy/releases/download/v$VERSION/trivy_${VERSION}_$asset"
curl -fsSL --retry 3 -o "$tmp/trivy.tgz" "$url"
if command -v sha256sum >/dev/null 2>&1; then
  got=$(sha256sum "$tmp/trivy.tgz" | cut -d ' ' -f 1)
else
  got=$(shasum -a 256 "$tmp/trivy.tgz" | cut -d ' ' -f 1)
fi
if [ "$got" != "$sum" ]; then
  echo "The download doesn't match the pinned checksum: $url ($got). Nothing was installed." >&2
  exit 1
fi
tar -xzf "$tmp/trivy.tgz" -C "$tmp" trivy
if [ -w "$dest" ]; then
  install -m 0755 "$tmp/trivy" "$dest/trivy"
else
  sudo install -m 0755 "$tmp/trivy" "$dest/trivy"
fi
"$dest/trivy" --version
