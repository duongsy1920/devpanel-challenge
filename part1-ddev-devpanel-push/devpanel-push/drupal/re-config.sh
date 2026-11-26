#!/usr/bin/env bash
#ddev-generated
# DevPanel runs the scripts in the repo's .devpanel/ folder when it deploys the app; it does not
# build the code or import the dumps itself. This one installs the Composer dependencies (vendor/
# is not in git), then, only while the database is still empty, restores the public files and
# the database that `ddev devpanel-push` committed. It is safe to run again: an existing site's
# data is never overwritten.
set -eu -o pipefail

cd "${APP_ROOT:?APP_ROOT is set by DevPanel}"

# DevPanel's deploy log shows only "run .devpanel/init.sh", not this script's output. Keep a
# copy in .logs/ (DevPanel creates it and git-ignores it) and name the failing command, so a
# broken deploy can be diagnosed from the app's code server.
mkdir -p .logs
LOG=".logs/devpanel-push-$(date +%Y%m%d-%H%M%S).log"
exec > >(tee -a "$LOG") 2>&1
trap 'echo "FAILED (exit $?) at line $LINENO: $BASH_COMMAND"' ERR
echo "== $(date -u '+%F %T') re-config.sh as $(id -un) in $APP_ROOT"
WEB_ROOT="${WEB_ROOT:-$APP_ROOT/web}"
FILES_DIR="$WEB_ROOT/sites/default/files"
DUMPS="$APP_ROOT/.devpanel/dumps"
# Credentials go in a private option file read with --defaults-file: not on the command line
# (visible in ps), and not MYSQL_PWD, which a ~/.my.cnf in the image silently overrides (that
# is what happened in the DDEV web container).
MYCNF="$(mktemp)"; trap 'rm -f "$MYCNF"' EXIT; chmod 600 "$MYCNF"
# The MariaDB client in DevPanel's image verifies the server certificate by default, and the
# cluster's database uses a self-signed one ("TLS/SSL error: self-signed certificate"). The
# connection stays encrypted; only the verification of that in-cluster certificate is skipped.
# It sits in [client-mariadb] so a MySQL client, which does not know the option, ignores it.
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n[client-mariadb]\ndisable-ssl-verify-server-cert\n' \
  "$DB_HOST" "${DB_PORT:-3306}" "$DB_USER" "${DB_PASSWORD:-}" > "$MYCNF"
sql() { mysql --defaults-file="$MYCNF" "$DB_NAME" "$@"; }
SUDO=""; command -v sudo >/dev/null 2>&1 && SUDO="sudo"

echo "== Composer dependencies ($(date -u +%T))"
if [ -f composer.json ]; then
  # Composer reports on stderr, which DevPanel's init.sh.log does not keep; the exec/tee above
  # captures it. The memory cap makes Composer fail with a message instead of taking the whole
  # container (Apache, Code Server) down with an OOM kill on small app sizes.
  COMPOSER_MEMORY_LIMIT="${COMPOSER_MEMORY_LIMIT:-768M}" \
    composer -n install --no-dev --no-progress --optimize-autoloader
  [ -f vendor/autoload.php ] || { echo "composer install left no vendor/autoload.php"; exit 1; }
  echo "== Composer done ($(date -u +%T))"
fi

echo "== Hash salt"
# Drupal needs a stable, secret salt; it is generated on the server and never committed.
[ -s .devpanel/salt.txt ] || openssl rand -hex 32 > .devpanel/salt.txt

mkdir -p "$FILES_DIR"
# A connection error must stop the script, not look like an empty database.
TABLES="$(sql -N -e 'SHOW TABLES')"

# The dumps are imported into an empty database (first deploy), or over an existing site only
# when `ddev devpanel-push --replace-remote` committed a new replace-token. The token last
# imported is remembered on the server (.logs/ is not in git), so an ordinary push, or running
# this script again, never overwrites what was edited on DevPanel.
TOKEN_FILE="$DUMPS/replace-token"
STATE_FILE=".logs/.devpanel-push-imported-token"
TOKEN="$(cat "$TOKEN_FILE" 2>/dev/null || true)"
REPLACE=0
if [ -n "$TABLES" ] && [ -n "$TOKEN" ] && [ "$TOKEN" != "$(cat "$STATE_FILE" 2>/dev/null || true)" ]; then
  REPLACE=1
fi

if [ -z "$TABLES" ] || [ "$REPLACE" = 1 ]; then
  if [ "$REPLACE" = 1 ]; then
    BACKUP=".logs/backup-before-replace-$(date -u +%Y%m%d-%H%M%S).sql.gz"
    echo "== Replace requested ($TOKEN): backing up the current database to $BACKUP"
    mysqldump --defaults-file="$MYCNF" --single-transaction --no-tablespaces "$DB_NAME" | gzip > "$BACKUP"
    # Keep the three newest backups; a site's dump can be large and .logs/ shares the app volume.
    ls -1t .logs/backup-before-replace-*.sql.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
    echo "== Dropping the current tables"
    { echo 'SET FOREIGN_KEY_CHECKS=0;'
      printf 'DROP TABLE IF EXISTS `%s`;\n' $TABLES
      echo 'SET FOREIGN_KEY_CHECKS=1;'; } | sql
  fi
  if [ -f "$DUMPS/files.tgz" ]; then
    echo "== Restoring public files"
    # Extracted over the existing directory: changed and new files are replaced, files that
    # exist only on the server are kept (the database no longer references them).
    $SUDO tar -xzf "$DUMPS/files.tgz" -C "$FILES_DIR"
  fi
  if [ -f "$DUMPS/db.sql.tgz" ]; then
    echo "== Importing the database"
    # db.sql.tgz is a tar archive holding db.sql; stream it straight into mysql.
    tar -xzOf "$DUMPS/db.sql.tgz" db.sql | sql
  fi
  [ -z "$TOKEN" ] || echo "$TOKEN" > "$STATE_FILE"
else
  echo "== Database already has tables and no new replace-token: keeping the existing site data"
fi

# Image styles, aggregated CSS/JS and twig cache are rebuilt here; the web server must write them.
$SUDO chown -R www-data:www-data "$FILES_DIR" 2>/dev/null || true
$SUDO chmod -R ug+rwX "$FILES_DIR" 2>/dev/null || true

if [ -x vendor/bin/drush ]; then
  echo "== Drupal cache rebuild"
  vendor/bin/drush -y cache:rebuild || echo "Warning: drush cache:rebuild failed" >&2
fi
echo "== Done"
