#!/usr/bin/env bash
# PLAYWRIGHT_CHROMIUM_PATH wrapper: run Chromium as the dedicated
# bizbrowser OS user so nftables skuid rules apply to it.
# Prereqs (setup-biz-browser-user.sh): user exists; sudoers entry allows
# the app user to run ONLY the chromium binary as bizbrowser, e.g.
#   ubuntu ALL=(bizbrowser) NOPASSWD: /usr/bin/chromium-browser
# Env: BIZ_BROWSER_REAL_CHROMIUM (default /usr/bin/chromium-browser),
#      BIZ_BROWSER_RUN_AS_USER (default bizbrowser)
set -euo pipefail
exec sudo -n -u "${BIZ_BROWSER_RUN_AS_USER:-bizbrowser}" \
  "${BIZ_BROWSER_REAL_CHROMIUM:-/usr/bin/chromium-browser}" "$@"
