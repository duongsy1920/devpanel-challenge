#!/usr/bin/env bash
#ddev-generated
# DevPanel runs init.sh on deploy; it just runs re-config.sh.
set -eu -o pipefail
exec bash "${APP_ROOT:?}/.devpanel/re-config.sh"