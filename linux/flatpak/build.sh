#!/usr/bin/env bash
# Builds the Umbra Flatpak bundle (#196): dist/umbra-<version>-linux-x64.flatpak.
#   linux/flatpak/build.sh [--install]
# Needs the .NET 10 SDK, gcc, libwebkitgtk-6.0-dev (the publish step, as for linux/package.sh), flatpak and
# flatpak-builder, and org.gnome.Platform//51 + org.gnome.Sdk//51 (installed from Flathub when missing).
# --install also installs the result for this user (flatpak install --user).
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
here=$repo/linux/flatpak
id=io.github.aminechr54.Umbra
ver=$(grep -oP '(?<=<Version>)[^<]+' "$repo/Directory.Build.props")
work=$repo/dist/flatpak
stage=$work/stage
rm -rf "$stage"; mkdir -p "$stage"
dotnet publish "$repo/src/Umbra.Linux" -c Release -r linux-x64 --self-contained true -p:DebugType=none -o "$stage/umbra" --nologo -v q
dotnet publish "$repo/src/Umbra.Cli" -c Release -r linux-x64 --self-contained true -p:DebugType=none -o "$stage/umbractl" --nologo -v q
echo "$ver" > "$stage/umbra/VERSION"
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak-builder --user --install-deps-from=flathub --force-clean --disable-rofiles-fuse \
  --state-dir="$work/.flatpak-builder" --repo="$work/repo" "$work/build" "$here/$id.yml"
bundle=$repo/dist/umbra-$ver-linux-x64.flatpak
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo "$work/repo" "$bundle" "$id"
sha256sum "$bundle" | sed "s|$repo/dist/||" > "$bundle.sha256"
echo "$bundle ($(du -h "$bundle" | cut -f1))"
if [ "${1:-}" = --install ]; then flatpak install --user -y --noninteractive --reinstall "$bundle"; fi
