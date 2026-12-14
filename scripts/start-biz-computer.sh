#!/usr/bin/env bash
set -euo pipefail

DISPLAY_NUMBER="${BIZ_COMPUTER_DISPLAY:-:99}"
DISPLAY="${DISPLAY_NUMBER}"
export DISPLAY

start_logged() {
  local pid_pattern="$1"
  local log_file="$2"
  shift 2
  if pgrep -f "$pid_pattern" >/dev/null 2>&1; then
    return 0
  fi
  nohup "$@" >>"$log_file" 2>&1 </dev/null &
}

command -v pgrep >/dev/null 2>&1 || { echo "pgrep is required to check existing desktop services." >&2; exit 1; }
command -v ss >/dev/null 2>&1 || { echo "ss is required to check VNC and noVNC ports." >&2; exit 1; }
command -v xdpyinfo >/dev/null 2>&1 || { echo "xdpyinfo is required to check the X display." >&2; exit 1; }

if ! DISPLAY="$DISPLAY" xdpyinfo >/dev/null 2>&1; then
  if ! command -v Xvfb >/dev/null 2>&1; then
    echo "Xvfb is not installed; cannot start Biz Computer display $DISPLAY." >&2
    exit 1
  fi
  start_logged '^Xvfb :99 ' /tmp/biz-xvfb.log Xvfb :99 -screen 0 1280x800x24 -nolisten tcp
  ready=0
  for _ in $(seq 1 30); do
    if DISPLAY="$DISPLAY" xdpyinfo >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
  done
  if [[ "$ready" != 1 ]]; then
    echo "Xvfb did not become ready on $DISPLAY; see /tmp/biz-xvfb.log." >&2
    exit 1
  fi
fi

if ! pgrep -x xfce4-session >/dev/null 2>&1; then
  start_logged 'startxfce4|xfce4-session' /tmp/biz-xfce.log env DISPLAY="$DISPLAY" startxfce4
fi

if ! ss -ltnH 'sport = :5900' | grep -q .; then
  if ! command -v x11vnc >/dev/null 2>&1; then
    echo "x11vnc is not installed; cannot start the VNC desktop." >&2
    exit 1
  fi
  start_logged 'x11vnc.*5900' /tmp/biz-x11vnc.log env DISPLAY="$DISPLAY" x11vnc -display "$DISPLAY" -forever -shared -localhost -rfbport 5900 -nopw
fi

if ! ss -ltnH 'sport = :6080' | grep -q .; then
  if ! command -v websockify >/dev/null 2>&1; then
    echo "websockify is not installed; cannot start noVNC." >&2
    exit 1
  fi
  NOVNC_WEB="${NOVNC_WEB_ROOT:-/usr/share/novnc}"
  if [[ ! -d "$NOVNC_WEB" ]]; then
    echo "noVNC web files were not found at $NOVNC_WEB." >&2
    exit 1
  fi
  # Localhost by default: noVNC is reached through the authenticated
  # Biz stream/proxy, never directly from the public internet.
  WEBSOCKIFY_HOST="${WEBSOCKIFY_HOST:-127.0.0.1}"
  start_logged 'websockify.*6080' /tmp/biz-novnc.log websockify --web="$NOVNC_WEB" "${WEBSOCKIFY_HOST}:6080" 127.0.0.1:5900
fi

echo "Biz Computer display $DISPLAY is ready (Xvfb/XFCE/VNC/noVNC reused or started)."
