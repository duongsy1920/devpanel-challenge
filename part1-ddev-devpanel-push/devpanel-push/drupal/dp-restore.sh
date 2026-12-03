#!/usr/bin/env bash
#ddev-generated
# Undoes a `ddev devpanel-push --replace`, or a failed one. Typed in the app's Code Server terminal, from any
# folder, with the time stamp the add-on printed:
#   sh /var/www/html/.devpanel/dp-restore.sh 20261203-084538
# Without a time stamp it lists the restore points and changes nothing. It puts back
# .logs/backup-before-replace-<T>.sql.gz and, when that run had to back up files, .logs/files-before-replace-<T>.tgz.
# Content changed on the app since that run is lost; what the run sent is still on the machine it came from.

# /bin/sh is dash on the app: everything below needs bash. A shell reads a script one command at a time,
# so dash never parses past this line.
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -eEu -o pipefail
APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$APP_ROOT/.logs"
BEAT="${DP_RESTORE_BEAT:-30}"
CMD="sh $APP_ROOT/.devpanel/dp-restore.sh"
cd "$APP_ROOT"

# Time stamps of the backups the importer kept (3 of each), newest first.
stamps() {
  local f
  for f in "$LOGS"/backup-before-replace-*.sql.gz "$LOGS"/files-before-replace-*.tgz; do
    f="${f##*-before-replace-}"
    printf '%s\n' "${f%%.*}"
  done | { grep -E '^[0-9]{8}-[0-9]{6}$' || true; } | sort -ru
}
list_points() {
  local t what
  echo "Restore points on this app, newest first:"
  for t in $(stamps); do
    what="database"
    if [ ! -f "$LOGS/backup-before-replace-$t.sql.gz" ]; then what=""; fi
    if [ -f "$LOGS/files-before-replace-$t.tgz" ]; then what="${what:+$what, }files"; fi
    printf '  %s  %s\n' "$t" "$what"
  done
  if [ -z "$(stamps)" ]; then echo "  none: a --replace makes one before it changes anything."; fi
}

if [ "$#" -eq 0 ]; then
  list_points
  newest="$(stamps | head -n 1)"
  echo "Nothing was restored. To restore one: $CMD <time stamp>${newest:+, for example $CMD $newest}"
  exit 0
fi
T="$1"
if [ "$#" -ne 1 ] || ! [[ $T =~ ^[0-9]{8}-[0-9]{6}$ ]]; then
  echo "Error: give one time stamp, like 20261203-084538 (the add-on printed it after the --replace)." >&2
  list_points
  exit 1
fi
DB_BACKUP=".logs/backup-before-replace-$T.sql.gz"
FILES_BACKUP=".logs/files-before-replace-$T.tgz"
if [ ! -f "$DB_BACKUP" ] && [ ! -f "$FILES_BACKUP" ]; then
  echo "Error: no backup with the time stamp $T." >&2
  list_points
  exit 1
fi

# The importer's lock: a restore and an import never run at the same time. Same rule as the importer: the
# heartbeat below touches it, so only a lock untouched for two hours was left by a killed run.
LOCK="$LOGS/dp-import.lock"
if [ -d "$LOCK" ] && [ -n "$(find "$LOCK" -maxdepth 0 -mmin +120)" ]; then rmdir "$LOCK"; fi
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "Error: an import or a restore is running (.logs/dp-import.lock): nothing was changed. Run this again when it is done." >&2
  exit 1
fi
HB=""
MYCNF=""
on_exit() {
  if [ -n "$HB" ]; then kill "$HB" 2>/dev/null || true; wait "$HB" 2>/dev/null || true; fi
  if [ -n "$MYCNF" ]; then rm -f "$MYCNF"; fi
  rmdir "$LOCK" 2>/dev/null || true
}
trap on_exit EXIT
# Its output goes nowhere: a sleep left behind must not hold the terminal (or a test's pipe) open.
( trap - ERR EXIT
  while sleep "$BEAT"; do
    kill -0 $$ 2>/dev/null || exit 0
    touch -c "$LOCK" 2>/dev/null || true
  done ) >/dev/null 2>&1 &
HB=$!

STEP=check
CHANGED=0
die() {
  trap - ERR
  if [ "$CHANGED" = 1 ]; then
    echo "Error: the restore failed at step $STEP: $1. The site may be half restored: run $CMD $T again; it starts by dropping every table." >&2
  else
    echo "Error: $1: nothing was changed." >&2
  fi
  exit 1
}
trap 'die "a command exited with $?"' ERR

SUDO=""
if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi
# Both backups are checked before anything changes.
if [ -f "$DB_BACKUP" ]; then gzip -t "$DB_BACKUP" 2>/dev/null || die "$DB_BACKUP is not a valid gzip file"; fi
if [ -f "$FILES_BACKUP" ]; then $SUDO tar -tzf "$FILES_BACKUP" >/dev/null 2>&1 || die "$FILES_BACKUP is not a valid archive"; fi

# Credentials in a private option file, as the importer does: the image's ~/.my.cnf overrides MYSQL_PWD,
# and the cluster database has a self-signed certificate (AI-NOTES #5, #9).
MYCNF="$(umask 077; mktemp "$LOGS/.dp-restore-XXXXXX")"
( umask 077; printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n[client-mariadb]\ndisable-ssl-verify-server-cert\n' \
  "${DB_HOST:?}" "${DB_PORT:-3306}" "${DB_USER:?}" "${DB_PASSWORD:-}" > "$MYCNF" )
sql() { mysql --defaults-file="$MYCNF" "${DB_NAME:?}" "$@"; }

STEP=database
if [ -f "$DB_BACKUP" ]; then
  echo "==> Database: dropping every table, then loading $DB_BACKUP"
  CHANGED=1
  # Every table, not only those in the backup: tables the replaced content brought must go too.
  TABLES="$(sql -N -e 'SHOW TABLES')"
  if [ -n "$TABLES" ]; then
    # shellcheck disable=SC2086 # one table name per word
    { echo 'SET FOREIGN_KEY_CHECKS=0;'; printf 'DROP TABLE IF EXISTS `%s`;\n' $TABLES; echo 'SET FOREIGN_KEY_CHECKS=1;'; } | sql
  fi
  gzip -dc "$DB_BACKUP" | sql
else
  echo "==> Database: no database backup from $T (the database was empty then): left as it is"
fi

STEP=files
WARN=""
DOCROOT="$(cat "$LOGS/dp-import.docroot" 2>/dev/null || echo web)"
FILES_DIR="$APP_ROOT/${DOCROOT:+$DOCROOT/}sites/default/files"
if [ -f "$FILES_BACKUP" ]; then
  echo "==> Files: putting back $FILES_BACKUP in ${DOCROOT:+$DOCROOT/}sites/default/files"
  CHANGED=1
  # As in the importer: extracted to a staging folder first, then the folder's contents are swapped, so files
  # added since then do not stay behind. Staging folders of a killed run start with .dp-new- too.
  STAGE="$FILES_DIR/.dp-new-restore-$T"
  $SUDO mkdir -p "$FILES_DIR"
  $SUDO find "$FILES_DIR" -mindepth 1 -maxdepth 1 -name '.dp-new-*' -exec rm -rf {} +
  $SUDO mkdir -p "$STAGE"
  $SUDO tar -xzf "$FILES_BACKUP" -C "$STAGE"
  $SUDO find "$FILES_DIR" -mindepth 1 -maxdepth 1 ! -name ".dp-new-restore-$T" -exec rm -rf {} +
  $SUDO find "$STAGE" -mindepth 1 -maxdepth 1 -exec mv -t "$FILES_DIR" {} +
  $SUDO rmdir "$STAGE"
  $SUDO chown -R www-data:www-data "$FILES_DIR" || WARN="chown of the files folder failed: Drupal may not be able to save uploads"
else
  echo "==> Files: no files backup from $T (the files folder was empty then): left as they are"
fi

STEP=cache-rebuild
echo "==> drush cache:rebuild"
if [ -x vendor/bin/drush ]; then vendor/bin/drush -y cache:rebuild || WARN="${WARN:+$WARN; }drush cache:rebuild failed"; fi
NTABLES="$(sql -N -e 'SHOW TABLES' | wc -l | tr -d ' ')"
trap - ERR

what="the database"
if [ ! -f "$DB_BACKUP" ]; then what=""; fi
if [ -f "$FILES_BACKUP" ]; then what="${what:+$what and }the files"; fi
echo "Restore OK: $what from $T ($NTABLES tables)."
if [ -n "$WARN" ]; then echo "Warning: $WARN" >&2; fi
