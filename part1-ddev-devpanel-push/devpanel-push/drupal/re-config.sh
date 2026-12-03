#!/usr/bin/env bash
#ddev-generated
# Runs ON DEVPANEL on deploy (init.sh) and on every push (Webhook CD): code only. Data never comes from
# git: `ddev devpanel-push --data|--replace` sends it with `devpanel upload`, and .devpanel/dp-import.sh,
# started by the console Command webhook, imports it.
set -eu -o pipefail
cd "${APP_ROOT:?APP_ROOT is set by DevPanel}"
WEB_ROOT="${WEB_ROOT:-$APP_ROOT/web}"
FILES_DIR="$WEB_ROOT/sites/default/files"

# Full log in .logs/ (DevPanel's own init.sh.log drops error messages).
mkdir -p .logs
exec > >(tee -a ".logs/devpanel-push-$(date +%Y%m%d-%H%M%S).log") 2>&1
trap 'echo "FAILED (exit $?) at line $LINENO: $BASH_COMMAND"' ERR
SUDO=""
if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi

echo "== Composer install"
COMPOSER_MEMORY_LIMIT=768M composer -n install --no-dev --no-progress --optimize-autoloader

echo "== Hash salt"
[ -s .devpanel/salt.txt ] || openssl rand -hex 32 > .devpanel/salt.txt

mkdir -p "$FILES_DIR"
$SUDO chown -R www-data:www-data "$FILES_DIR" 2>/dev/null || true
echo "== Cache rebuild"; vendor/bin/drush -y cache:rebuild || true
echo "== Done"
