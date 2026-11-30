#!/usr/bin/env bash
# Arm an area on the server. Run as root, in an interactive terminal:  deploy/arm.sh us_market
# The arm secret never enters an agent's environment: it is read from the root-only file here and used only for this command.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
set -a; . /etc/quantgent/env; set +a
exec sudo -u quantgent --preserve-env=QUANTGENT_ARM_SECRET,ALPACA_LIVE_KEY_ID,ALPACA_LIVE_SECRET,DERIV_TOKEN,DERIV_APP_ID,DERIV_REAL_ACCOUNT_ID \
  env QUANTGENT_HOME=/var/lib/quantgent /usr/bin/node /opt/quantgent-v2/bin/quantgent.js arm "$@"
