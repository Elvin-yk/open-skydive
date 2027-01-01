#!/bin/bash
# Invoke in a dedicated, disposable Linux guest. Start a new display and bus per case.
set -euo pipefail
umask 077
export LAB="${LAB:-$HOME}"
export PATH="$LAB/sky:$PATH"
export OUT="$LAB/results/$1"
mkdir -p "$LAB/results"
mkdir "$OUT"
if xdpyinfo -display :91 >/dev/null 2>&1; then echo 'Display occupied' >&2; exit 1; fi
root=$(mktemp -d)
export HOME="$root" XDG_CONFIG_HOME="$root/.config" XDG_CACHE_HOME="$root/.cache"
export XDG_RUNTIME_DIR="$root/run" XDG_DATA_HOME="$root/.local/share" LANG=C.UTF-8 LC_ALL=C.UTF-8
mkdir -p "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME"
ln -s "$LAB/.cache/open-skydive" "$XDG_CACHE_HOME/open-skydive"
export DISPLAY=:91
cleanup() {
  pulseaudio -k >/dev/null 2>&1 || :
  kill "$display_pid" 2>/dev/null || :
  wait "$display_pid" || :
  rm -rf -- "$root"
}
Xvfb "$DISPLAY" -screen 0 1440x900x24 -nolisten tcp -ac >"$OUT/display.log" 2>&1 &
display_pid=$!
trap cleanup EXIT
for i in {1..40}; do xdpyinfo >/dev/null 2>&1 && break; sleep .1; done
kill -0 "$display_pid"
cd "$LAB/evaluation"
dbus-run-session -- bash -ec '
  export GTK_MODULES=gail:atk-bridge
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
  python3 access.py reload >/dev/null
  openbox >"$OUT/wm.log" 2>&1 &
  sleep .4
  xcompmgr -n >"$OUT/composite.log" 2>&1 &
  tint2 >"$OUT/panel.log" 2>&1 &
  pulseaudio --start --exit-idle-time=-1
  pactl load-module module-null-sink sink_name=voice rate=48000 >/dev/null
  pactl load-module module-remap-source master=voice.monitor source_name=fixture_mic channels=1 >/dev/null
  pactl set-default-source fixture_mic
  pactl list short sources
  xset r off
  pactl get-default-source
  stdbuf -oL xinput test-xi2 --root >"$OUT/input.log" 2>&1 &
  monitor=$!
  if [ "${SKYDIVE_AUDIO_DIAGNOSTIC:-0}" = 1 ]; then
    parec --device=fixture_mic --rate=16000 --channels=1 --format=s16le --raw >"$OUT/captured.pcm" &
    recorder=$!
  fi
  status=0
  node run.mjs "$@" || status=$?
  kill "$monitor" || :
  if [ -n "${recorder:-}" ]; then kill "$recorder" || :; fi
  pulseaudio -k || :
  exit "$status"
' -- "$@" >"$OUT/session.log" 2>&1
