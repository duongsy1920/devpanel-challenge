#!/usr/bin/env bash
#ddev-generated
# DevPanel's templates use init.sh on a fresh deploy and re-config.sh afterwards. Both must end
# with the same site, so this one just runs re-config.sh (which only imports into an empty DB).
set -eu -o pipefail
exec bash "${APP_ROOT:?APP_ROOT is set by DevPanel}/.devpanel/re-config.sh"
