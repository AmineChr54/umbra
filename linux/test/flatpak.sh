#!/usr/bin/env bash
# The installed Flatpak end to end (#196): linux/flatpak/build.sh --install first. In a throwaway Xvfb + openbox + D-Bus
# session with a throwaway profile (UMBRA_DATA_DIR, passed into the sandbox), driven by the Flatpak's own umbractl
# (flatpak run --command=umbractl: the control socket is in the app's private TMPDIR). Checks: it starts, status answers
# from this profile, X11 pinning, the update check is off (Flatpak updates it), the sandbox web extension loaded (else no
# widget page opens at all), a new widget renders and can be captured, Settings renders, quit.
#
#   linux/test/flatpak.sh [out-dir]      (default dist/flatpak-linux)
set -u
id=io.github.aminechr54.Umbra
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
if [ "${UMBRA_FP_INSIDE:-}" = "" ]; then
  for tool in flatpak xvfb-run openbox dbus-run-session python3; do command -v $tool >/dev/null || { echo "flatpak.sh: $tool is not installed" >&2; exit 2; }; done
  flatpak info --user $id >/dev/null 2>&1 || { echo "flatpak.sh: $id is not installed; run linux/flatpak/build.sh --install" >&2; exit 2; }
  out=${1:-$repo/dist/flatpak-linux}; mkdir -p "$out"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/umbra-fp-XXXXXX")
  # Its own runtime dir: flatpak run forwards $XDG_RUNTIME_DIR/wayland-0 whenever it exists, even with WAYLAND_DISPLAY
  # unset, so on a Wayland desktop (or WSLg) the app would open on the caller's real display instead of Xvfb.
  mkdir -m 700 "$tmp/run"
  XDG_RUNTIME_DIR="$tmp/run" UMBRA_FP_INSIDE=1 UMBRA_FP_TMP="$tmp" UMBRA_FP_OUT="$(cd "$out" && pwd)" \
    xvfb-run -a -s "-screen 0 1600x900x24" dbus-run-session -- "$0"
  code=$?
  [ "${UMBRA_KEEP:-}" = 1 ] && echo "kept: $tmp" || rm -rf "$tmp"
  exit $code
fi

# ----- inside the throwaway session -----
tmp=$UMBRA_FP_TMP; out=$UMBRA_FP_OUT; prof=$tmp/profile; mkdir -p "$prof"
unset WAYLAND_DISPLAY # an X11 session: never the caller's Wayland display (WSLg sets one)
failed=0
check() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; failed=1; fi; }
openbox >/dev/null 2>&1 &
sandbox=(--env=UMBRA_DATA_DIR="$prof" --env=UMBRA_WEB_CONSOLE="${UMBRA_WEB_CONSOLE:-}" --filesystem="$tmp")
ctl() { flatpak run "${sandbox[@]}" --command=umbractl $id "$@"; }
flatpak run "${sandbox[@]}" $id --background > "$tmp/stdout.txt" 2>&1 &
for _ in $(seq 1 60); do ctl status >/dev/null 2>&1 && break; sleep 1; done
status=$(ctl status 2>&1)
check 'the Flatpak starts and umbractl (inside it) answers' 'echo "$status" | grep -q "\"version\""'
# Every call below must reach this throwaway profile, never a real one.
if ! echo "$status" | grep -q "\"dataDir\": \"$prof\""; then echo "FAIL  status is not from the test profile: stopping"; ctl quit >/dev/null 2>&1; exit 1; fi
echo "      $(echo "$status" | grep -E '"version"|"pinBackend"' | tr -d ' \n')"
check 'widgets are pinned through X11' 'echo "$status" | grep -q "\"pinBackend\": \"x11\""'
check 'gtk4-layer-shell is inside the Flatpak where the host loads it from (KDE, Sway, Hyprland)' \
  'flatpak run --command=sh $id -c "ls /app/lib/libgtk4-layer-shell.so.0" >/dev/null 2>&1 && ! grep -q "gtk4-layer-shell is not installed" "$prof/umbra.log"'
check 'the update check is off: Flatpak updates it' 'echo "$status" | tr -d " \n" | grep -q "\"supported\":false,\"flatpak\":true"'
check 'the sandbox web extension is there and loads (no refusal in the log)' \
  '[ -f "$prof/umbra.log" ] && ! grep -q "Sandbox extension missing" "$prof/umbra.log"'

ctl new fp-widget >/dev/null 2>&1; sleep 6
ctl list > "$tmp/list.json" 2>/dev/null # flatpak's own "F:" notices go to stderr
check 'a new widget is listed and open' 'python3 -c "import json,sys; sys.exit(0 if any(w[\"id\"]==\"fp-widget\" and w[\"open\"] for w in json.load(open(sys.argv[1]))) else 1)" "$tmp/list.json"'
ctl capture fp-widget "$tmp/fp-widget.png" >/dev/null 2>&1
check 'it renders and umbractl capture returns a PNG' '[ -s "$tmp/fp-widget.png" ] && [ "$(head -c 4 "$tmp/fp-widget.png" | od -An -tx1 | tr -d " \n")" = 89504e47 ]'
ctl capture settings:about "$tmp/settings.png" >/dev/null 2>&1; sleep 4; ctl capture settings:about "$tmp/settings.png" >/dev/null 2>&1 # the second one after the page switch settled
# Known limit: under Flatpak a settings:<page> capture (a hidden window, WebKit's sub-sandboxed web process) can come back
# with an empty content area; the visible window below renders in full.
check 'Settings can be captured' '[ -s "$tmp/settings.png" ]'
# Launching it again opens the running one's Settings window; the screen (this throwaway Xvfb only) shows what the user sees.
timeout 20 flatpak run "${sandbox[@]}" $id >/dev/null 2>&1
sleep 5
command -v import >/dev/null && import -window root "$tmp/screen.png" 2>/dev/null
check 'a second launch exits and leaves one host' '[ "$(pgrep -fc "/app/lib/umbra/umbra")" -le 1 ]'
cp "$tmp"/*.png "$prof/umbra.log" "$out/" 2>/dev/null

ctl quit >/dev/null 2>&1
for _ in $(seq 1 20); do pgrep -f "bwrap.*$id|/app/lib/umbra/umbra" >/dev/null || break; sleep 0.5; done
check 'quit ends it' '! pgrep -f "/app/lib/umbra/umbra" >/dev/null'
if [ $failed != 0 ]; then echo "--- umbra.log"; tail -n 30 "$prof/umbra.log" 2>/dev/null; echo "--- output"; tail -n 20 "$tmp/stdout.txt"; fi
[ $failed = 0 ] && echo "FLATPAK TEST PASSED" || echo "FLATPAK TEST FAILED"
exit $failed
