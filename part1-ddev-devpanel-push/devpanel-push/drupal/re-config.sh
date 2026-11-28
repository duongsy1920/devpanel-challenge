#!/usr/bin/env bash
#ddev-generated
# Runs ON DEVPANEL after it clones the repo: installs Composer packages, then imports the
# dumps into the database only while the database is still empty.
set -eu -o pipefail
cd "${APP_ROOT:?APP_ROOT is set by DevPanel}"
WEB_ROOT="${WEB_ROOT:-$APP_ROOT/web}"
FILES_DIR="$WEB_ROOT/sites/default/files"
DUMPS="$APP_ROOT/.devpanel/dumps"

# Full log in .logs/ (DevPanel's own init.sh.log drops error messages).
mkdir -p .logs
exec > >(tee -a ".logs/devpanel-push-$(date +%Y%m%d-%H%M%S).log") 2>&1
trap 'echo "FAILED (exit $?) at line $LINENO: $BASH_COMMAND"' ERR

# DB credentials in a private option file: the image's ~/.my.cnf overrides MYSQL_PWD,
# and the cluster database uses a self-signed TLS certificate.
MYCNF="$(mktemp)"; trap 'rm -f "$MYCNF"' EXIT; chmod 600 "$MYCNF"
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n[client-mariadb]\ndisable-ssl-verify-server-cert\n' \
  "$DB_HOST" "${DB_PORT:-3306}" "$DB_USER" "${DB_PASSWORD:-}" > "$MYCNF"
sql() { mysql --defaults-file="$MYCNF" "$DB_NAME" "$@"; }
SUDO=""; command -v sudo >/dev/null 2>&1 && SUDO="sudo"

echo "== Composer install"
COMPOSER_MEMORY_LIMIT=768M composer -n install --no-dev --no-progress --optimize-autoloader

echo "== Hash salt"
[ -s .devpanel/salt.txt ] || openssl rand -hex 32 > .devpanel/salt.txt

mkdir -p "$FILES_DIR"
TABLES="$(sql -N -e 'SHOW TABLES')"
TOKEN="$(cat "$DUMPS/replace-token" 2>/dev/null || true)"
DONE_TOKEN="$(cat .logs/.imported-token 2>/dev/null || true)"
if [ -z "$TABLES" ] || { [ -n "$TOKEN" ] && [ "$TOKEN" != "$DONE_TOKEN" ]; }; then
  if [ -n "$TABLES" ]; then
    BACKUP=".logs/backup-before-replace-$(date -u +%Y%m%d-%H%M%S).sql.gz"
    echo "== Replace requested ($TOKEN): backing up the database to $BACKUP"
    mysqldump --defaults-file="$MYCNF" --single-transaction --no-tablespaces "$DB_NAME" | gzip > "$BACKUP"
    echo "== Dropping the current tables"
    { echo 'SET FOREIGN_KEY_CHECKS=0;'; printf 'DROP TABLE IF EXISTS `%s`;\n' $TABLES; echo 'SET FOREIGN_KEY_CHECKS=1;'; } | sql
  fi
  echo "== Restoring files";    $SUDO tar -xzf "$DUMPS/files.tgz" -C "$FILES_DIR"
  echo "== Importing database"; tar -xzOf "$DUMPS/db.sql.tgz" db.sql | sql
  [ -z "$TOKEN" ] || echo "$TOKEN" > .logs/.imported-token
else
  echo "== Database already has tables and no new replace-token: keeping the site's data"
fi
$SUDO chown -R www-data:www-data "$FILES_DIR" 2>/dev/null || true
echo "== Cache rebuild"; vendor/bin/drush -y cache:rebuild || true
echo "== Done"