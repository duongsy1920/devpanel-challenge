#!/usr/bin/env bash
#ddev-generated
# DevPanel runs the scripts in the repo's .devpanel/ folder when it deploys the app; it does not
# build the code or import the dumps itself. This one installs the Composer dependencies (vendor/
# is not in git), then, only while the database is still empty, restores the public files and
# the database that `ddev devpanel-push` committed. It is safe to run again: an existing site's
# data is never overwritten.
set -eu -o pipefail

cd "${APP_ROOT:?APP_ROOT is set by DevPanel}"
WEB_ROOT="${WEB_ROOT:-$APP_ROOT/web}"
FILES_DIR="$WEB_ROOT/sites/default/files"
DUMPS="$APP_ROOT/.devpanel/dumps"
# Credentials go in a private option file read with --defaults-file: not on the command line
# (visible in ps), and not MYSQL_PWD, which a ~/.my.cnf in the image silently overrides (that
# is what happened in the DDEV web container).
MYCNF="$(mktemp)"; trap 'rm -f "$MYCNF"' EXIT; chmod 600 "$MYCNF"
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n' \
  "$DB_HOST" "${DB_PORT:-3306}" "$DB_USER" "${DB_PASSWORD:-}" > "$MYCNF"
sql() { mysql --defaults-file="$MYCNF" "$DB_NAME" "$@"; }
SUDO=""; command -v sudo >/dev/null 2>&1 && SUDO="sudo"

echo "== Composer dependencies"
[ -f composer.json ] && composer -n install --no-dev --no-progress --optimize-autoloader

echo "== Hash salt"
# Drupal needs a stable, secret salt; it is generated on the server and never committed.
[ -s .devpanel/salt.txt ] || openssl rand -hex 32 > .devpanel/salt.txt

mkdir -p "$FILES_DIR"
# A connection error must stop the script, not look like an empty database.
TABLES="$(sql -N -e 'SHOW TABLES')"
if [ -z "$TABLES" ]; then
  if [ -f "$DUMPS/files.tgz" ]; then
    echo "== Restoring public files"
    $SUDO tar -xzf "$DUMPS/files.tgz" -C "$FILES_DIR"
  fi
  if [ -f "$DUMPS/db.sql.tgz" ]; then
    echo "== Importing the database"
    # db.sql.tgz is a tar archive holding db.sql; stream it straight into mysql.
    tar -xzOf "$DUMPS/db.sql.tgz" db.sql | sql
  fi
else
  echo "== Database already has tables: keeping the existing site data"
fi

# Image styles, aggregated CSS/JS and twig cache are rebuilt here; the web server must write them.
$SUDO chown -R www-data:www-data "$FILES_DIR" 2>/dev/null || true
$SUDO chmod -R ug+rwX "$FILES_DIR" 2>/dev/null || true

if [ -x vendor/bin/drush ]; then
  echo "== Drupal cache rebuild"
  vendor/bin/drush -y cache:rebuild || echo "Warning: drush cache:rebuild failed" >&2
fi
echo "== Done"
