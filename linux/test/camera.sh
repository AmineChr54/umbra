#!/usr/bin/env bash
# The Linux webcam timelapse (#363) end to end in a throwaway session, with GStreamer's test pattern as the camera
# (UMBRA_TEST_CAMERA=pattern, a Debug-only hook; the real camera portal and a real webcam are a human check):
# a start without a click is refused; a click shows the host-drawn camera prompt; Allow only works once the pointer
# really came onto it; the recording takes its stills, renders an H.264 MP4 into the widget's folder and deletes the
# stills; the page only ever sees the file and folder names; a second click starts again without a prompt; no
# umbractl command reaches the camera.
#   linux/test/camera.sh      Needs what headless.sh needs, plus GStreamer (base, good, ugly) and optionally ffprobe.
set -u
here=$(cd "$(dirname "$0")" && pwd)
for e in videotestsrc jpegenc x264enc mp4mux multifilesrc; do
  gst-inspect-1.0 "$e" >/dev/null 2>&1 || { echo "camera.sh: GStreamer element $e is missing (gstreamer1.0-plugins-base/-good/-ugly)" >&2; exit 2; }
done
UMBRA_TEST_CAMERA=pattern "$here/headless.sh" -w "$here/camera-widget" -s 4 -- bash -c '
  set -u
  fail() { echo "FAIL  $*"; tail -n 15 "$UMBRA_DATA_DIR/umbra.log"; exit 1; }
  w=camera-widget
  get() { $UMBRACTL data $w "$1" 2>/dev/null; }
  out="$UMBRA_DATA_DIR/videos"; mkdir -p "$out"
  # The widget saves into a folder of its own in the throwaway profile, as if picked in the host folder dialog.
  printf "{\"camera-widget\": \"%s\"}" "$out" > "$UMBRA_DATA_DIR/timelapse.json"

  for _ in $(seq 1 20); do get status | grep -q state && break; sleep 0.5; done
  get status | grep -q "\"state\": \"idle\"" && get status | grep -q "\"cameraApproved\": false" \
    && echo "ok    status answers: idle, the camera not approved yet" || fail "status: $(get status)"

  $UMBRACTL data $w go 1 >/dev/null; sleep 1.5
  get noclick | grep -q "Click the widget first" && echo "ok    a start without a physical click is refused" || fail "no-click start: $(get noclick)"

  # A real left click on the widget: the host shows its own prompt (never the page).
  xdotool mousemove 450 350 click 1; sleep 1.5
  win=$(xdotool search --name "allow this widget to use your camera" | head -1)
  [ -n "$win" ] || fail "no camera prompt after the click"
  echo "ok    the click showed the host-drawn camera prompt"
  [ -n "${SHOT:-}" ] && import -window root "$SHOT"
  eval "$(xdotool getwindowgeometry --shell "$win")"
  # Allow is the left of the two buttons in the bottom-right corner. A click at once, before the pointer came onto it, does nothing.
  ax=$((X + WIDTH - 131)); ay=$((Y + HEIGHT - 54))
  xdotool mousemove $ax $ay click 1; sleep 0.5
  xdotool search --name "allow this widget to use your camera" >/dev/null && echo "ok    Allow does nothing before it is armed" \
    || fail "the prompt took a click that came before Allow was armed"
  xdotool mousemove $((ax - 200)) $((ay - 100)); sleep 0.3
  xdotool mousemove $ax $ay; sleep 1.2
  xdotool click 1; sleep 1
  [ -n "${REC_SHOT:-}" ] && import -window root "$REC_SHOT" # while recording: the red dot on the widget
  xdotool search --name "allow this widget to use your camera" >/dev/null && fail "Allow did not close the prompt"

  for _ in $(seq 1 60); do get last | grep -q "\"file\": \"Timelapse" && break; sleep 0.5; done
  get clicked | grep -q "\"ok\": true" && echo "ok    allowed: the timelapse started from the click" || fail "start: $(get clicked)"
  last=$(get last)
  echo "$last" | grep -q "\"state\": \"idle\"" && echo "$last" | grep -q "\"framesCaptured\": 3" \
    && echo "ok    it took its 3 stills and finished" || fail "session: $last"
  echo "$last" | grep -q "\"folder\": \"videos\"" && ! echo "$last" | grep -q "$UMBRA_DATA_DIR" \
    && echo "ok    the page sees only the file and folder names, never a path" || fail "the page saw a path: $last"
  mp4=$(ls "$out"/Timelapse*.mp4 2>/dev/null | head -1)
  [ -s "$mp4" ] && echo "ok    the MP4 is in the widget folder ($(basename "$mp4"), $(stat -c %s "$mp4") bytes)" || fail "no video in $out"
  if command -v ffprobe >/dev/null; then
    info=$(ffprobe -v error -count_frames -show_entries stream=codec_name,width,height,nb_read_frames -of csv=p=0 "$mp4")
    [ "$info" = "h264,1280,720,3" ] && echo "ok    H.264 1280x720, one frame per still ($info)" || fail "video: $info"
  fi
  [ -z "$(ls -A "$UMBRA_DATA_DIR/data/timelapse" 2>/dev/null)" ] && echo "ok    the stills were deleted after the render" \
    || fail "stills left: $(ls -R "$UMBRA_DATA_DIR/data/timelapse")"

  $UMBRACTL data $w --remove clicked >/dev/null
  xdotool mousemove 450 350 click 1; sleep 1.5
  xdotool search --name "allow this widget to use your camera" >/dev/null && fail "asked again although approved"
  for _ in $(seq 1 20); do get clicked | grep -q ok && break; sleep 0.5; done
  get clicked | grep -q "\"ok\": true" && echo "ok    approved: the next click starts without a prompt" || fail "second start: $(get clicked)"
  for _ in $(seq 1 60); do [ "$(ls "$out"/Timelapse*.mp4 2>/dev/null | wc -l)" -ge 2 ] && break; sleep 0.5; done
  [ "$(ls "$out"/Timelapse*.mp4 | wc -l)" -ge 2 ] && echo "ok    a second video, under a new name (nothing overwritten)" || fail "no second video: $(ls "$out")"

  $UMBRACTL help 2>&1 | grep -i -E "timelapse|camera" && fail "umbractl offers a camera command" ; echo "ok    no umbractl command reaches the camera"
  echo "CAMERA TEST PASSED"
'
