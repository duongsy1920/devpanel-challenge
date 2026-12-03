#!/usr/bin/env bash
#ddev-generated
# Imports the data that `ddev devpanel-push --data|--replace` sent with `devpanel upload` (the CLI puts each
# file in the app root): dp-<job>-db.sql.gz, dp-<job>-files.tgz and, last, dp-<job>-job.txt.
# Started by the console Command webhook through dp-import.sh. It prints nothing (the webhook log is public):
#   - progress and result: <docroot>/dp-import-status/<job>.txt, public but named by 128 random bits, and
#     deleted by the add-on's cleanup call (a run without a job). If that call never comes (machine off,
#     Ctrl+C), the file stays until the next importer run, which deletes status files older than one hour;
#   - details: .logs/dp-import-<time>.log (outside the docroot).
set -eEu -o pipefail
shopt -s nullglob
IMPORTER_VERSION=1
JOB_FORMAT=1
APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$APP_ROOT/.logs"
BEAT="${DP_IMPORT_BEAT:-30}"
cd "$APP_ROOT"
mkdir -p "$LOGS"
LOG_NAME="dp-import-$(date -u +%Y%m%d-%H%M%S)-$$.log"
exec >>"$LOGS/$LOG_NAME" 2>&1
echo "== dp-import $IMPORTER_VERSION started $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# One run at a time. The heartbeat touches the lock, so a lock untouched for two hours was left by a killed
# run; its age alone would also count an import that is still running after two hours as left behind.
LOCK="$LOGS/dp-import.lock"
if [ -d "$LOCK" ] && [ -n "$(find "$LOCK" -maxdepth 0 -mmin +120)" ]; then rmdir "$LOCK"; fi
if ! mkdir "$LOCK" 2>/dev/null; then echo "another import is running: nothing done"; exit 0; fi
WORK=""
HB=""
STATUS_DIR=""
PARTS=()   # backups being written: removed on exit unless renamed to their final name
stop_heartbeat() {
  if [ -n "$HB" ]; then kill "$HB" 2>/dev/null || true; wait "$HB" 2>/dev/null || true; HB=""; fi
}
on_exit() {
  stop_heartbeat
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
  if [ "${#PARTS[@]}" -gt 0 ]; then ${SUDO:-} rm -f -- "${PARTS[@]}" 2>/dev/null || true; fi
  rmdir "$LOCK" 2>/dev/null || true
}
trap on_exit EXIT

# Status files are public. When the add-on's cleanup call never came (machine off, Ctrl+C), this run deletes
# the ones older than one hour; nothing deletes them between runs. Same for uploads whose job never arrived.
sweep() {
  if [ -d "$1" ]; then find "$1" -maxdepth 1 -type f \( -name '*.txt' -o -name '.*.tmp' \) -mmin +60 -delete; fi
  find "$APP_ROOT" -maxdepth 1 -type f \( -name 'dp-*-db.sql.gz' -o -name 'dp-*-files.tgz' -o -name 'dp-*-job.txt' \) \
    -mmin +60 -delete
}
status_dir_for() { printf '%s/%sdp-import-status' "$APP_ROOT" "${1:+$1/}"; }
REMEMBERED_DOCROOT="$(cat "$LOGS/dp-import.docroot" 2>/dev/null || echo web)"

jobs=("$APP_ROOT"/dp-*-job.txt)
if [ "${#jobs[@]}" -eq 0 ]; then
  # The add-on's cleanup call, after its final read of the status: delete every status file.
  STATUS_DIR="$(status_dir_for "$REMEMBERED_DOCROOT")"
  echo "== no job: deleting the status files in $STATUS_DIR"
  if [ -d "$STATUS_DIR" ]; then find "$STATUS_DIR" -maxdepth 1 -type f \( -name '*.txt' -o -name '.*.tmp' \) -delete; fi
  sweep "$STATUS_DIR"
  exit 0
fi

JOB_FILE="$(ls -1t "${jobs[@]}" | head -n 1)"
JOB="${JOB_FILE##*/dp-}"
JOB="${JOB%-job.txt}"
declare -A J=()
while IFS='=' read -r k v || [ -n "$k" ]; do
  [ -z "$k" ] || J["$k"]="${v%$'\r'}"
done < "$JOB_FILE"
if ! [[ "$JOB" =~ ^[0-9a-f]{32}$ ]] || [ "${J[job]:-}" != "$JOB" ]; then
  echo "ignoring $JOB_FILE: the name and the job id do not match"; rm -f "$JOB_FILE"; exit 0
fi
DOCROOT="${J[docroot]:-}"
if ! [[ "$DOCROOT" =~ ^[A-Za-z0-9._/-]*$ ]] || [[ "$DOCROOT" == *..* ]]; then
  echo "ignoring $JOB_FILE: invalid docroot"; rm -f "$JOB_FILE"; exit 0
fi
printf '%s\n' "$DOCROOT" > "$LOGS/dp-import.docroot"
STATUS_DIR="$(status_dir_for "$DOCROOT")"
mkdir -p "$STATUS_DIR"
sweep "$STATUS_DIR"
# Half-written backups of a killed run: never a restore point (the lock says no other run is writing).
find "$LOGS" -maxdepth 1 -type f -name '*-before-replace-*.part' -delete
for other in "${jobs[@]}"; do [ "$other" = "$JOB_FILE" ] || rm -f "$other"; done

MODE="${J[mode]:-}"
STATE=running
STEP=start
EXTRA=""
WORK="$LOGS/dp-import-$JOB"
mkdir -p "$WORK"
chmod 700 "$WORK"
render() {
  # One temp file per writer: the heartbeat renders too, and a shared name made one mv fail.
  local tmp="$STATUS_DIR/.$JOB.$BASHPID.tmp"
  { printf 'state=%s\nstep=%s\nimporter=%s\nmode=%s\nbeat=%s\n' "$STATE" "$STEP" "$IMPORTER_VERSION" "$MODE" "$(date +%s)"
    printf '%s' "$EXTRA"; } > "$tmp" && mv -f "$tmp" "$STATUS_DIR/$JOB.txt"
}
step() {
  STEP="$1"
  echo "== $STEP"
  printf 'STATE=%q\nSTEP=%q\nEXTRA=%q\n' "$STATE" "$STEP" "$EXTRA" > "$WORK/state"
  render
}
# The backups made so far: a failure after the DROP must still tell where the way back is.
kept() {
  if [ "${BACKUP:-none}" != none ]; then printf 'backup=%s\n' "$BACKUP"; fi
  if [ "${FILES_BACKUP:-none}" != none ]; then printf 'files_backup=%s\n' "$FILES_BACKUP"; fi
}
fail() {
  trap - ERR
  stop_heartbeat
  STATE=error
  EXTRA="message=$1"$'\n'"$(kept)"$'\n'
  echo "FAILED at $STEP: $1"
  render || true
  exit 1
}
# A refusal on purpose (the data would overwrite a database that is not empty) is the importer doing its
# job: exit 0, so the app's Activities show no error. The add-on reads state=refused and exits 1.
refuse() {
  trap - ERR
  stop_heartbeat
  STATE=refused
  EXTRA="message=$1"$'\n'"$(kept)"$'\n'
  echo "REFUSED at $STEP: $1"
  render || true
  exit 0
}
trap 'fail "step $STEP failed (exit $?); details in .logs/$LOG_NAME on the app"' ERR
step start
# Heartbeat: a step can take minutes (a large import); a stale beat tells the add-on the importer died, and
# a fresh lock tells the next run this one is alive. If the importer is killed (kill -9, out of memory) this
# subshell is left behind: it stops at once, or it would keep the lock fresh and block every later import.
( trap - ERR EXIT
  while sleep "$BEAT"; do
    kill -0 $$ 2>/dev/null || exit 0
    touch -c "$LOCK" 2>/dev/null || true
    . "$WORK/state" 2>/dev/null && render 2>/dev/null || true
  done ) &
HB=$!

[ "${J[version]:-}" = "$JOB_FORMAT" ] || fail "job format ${J[version]:-unknown} is not supported by importer $IMPORTER_VERSION: run ddev devpanel-push (code) and wait for the deploy"
case "$MODE" in load|replace) ;; *) fail "unknown mode: ${MODE:-none}" ;; esac
DB_FILE="dp-$JOB-db.sql.gz"
FILES_FILE="dp-$JOB-files.tgz"
[ "${J[db]:-}" = "$DB_FILE" ] && [ "${J[files]:-}" = "$FILES_FILE" ] || fail "the job names files other than its own"

step receive
for f in "$DB_FILE" "$FILES_FILE"; do
  [ -f "$APP_ROOT/$f" ] || fail "upload missing: $f"
  mv "$APP_ROOT/$f" "$WORK/"
done
mv "$JOB_FILE" "$WORK/"

step checksums
[ "$(sha256sum "$WORK/$DB_FILE" | cut -d' ' -f1)" = "${J[db_sha256]:-}" ] || fail "the database dump does not match its checksum: send it again"
[ "$(sha256sum "$WORK/$FILES_FILE" | cut -d' ' -f1)" = "${J[files_sha256]:-}" ] || fail "the files archive does not match its checksum: send it again"

# Database credentials in a private option file: the image's ~/.my.cnf overrides MYSQL_PWD, and the
# cluster database has a self-signed certificate (AI-NOTES #5, #9).
MYCNF="$WORK/my.cnf"
( umask 077; printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n[client-mariadb]\ndisable-ssl-verify-server-cert\n' \
  "${DB_HOST:?}" "${DB_PORT:-3306}" "${DB_USER:?}" "${DB_PASSWORD:-}" > "$MYCNF" )
sql() { mysql --defaults-file="$MYCNF" "${DB_NAME:?}" "$@"; }

step check-database
TABLES="$(sql -N -e 'SHOW TABLES')"
BACKUP=none
TS="$(date -u +%Y%m%d-%H%M%S)"   # one time stamp for the database and files backups of this run
if [ -n "$TABLES" ]; then
  [ "$MODE" = replace ] || refuse "the database is not empty: use ddev devpanel-push --replace, which backs it up first"
  step backup
  # Written to .part, checked, then renamed: a dump that dies half-way never sits under a final name,
  # where the keep-3 prune and the restore instructions (newest first) would take it for a backup.
  part="$APP_ROOT/.logs/backup-before-replace-$TS.sql.gz.part"
  PARTS+=("$part")
  mysqldump --defaults-file="$MYCNF" --single-transaction --no-tablespaces "$DB_NAME" | gzip > "$part" \
    || fail "the database backup failed: nothing was changed"
  gzip -t "$part" || fail "the backup is not a valid gzip file: nothing was changed"
  n="$(gzip -dc "$part" | grep -c 'CREATE TABLE' || true)"
  [ "${n:-0}" -gt 0 ] || fail "the backup holds no table: nothing was changed"
  mv -f "$part" "$APP_ROOT/.logs/backup-before-replace-$TS.sql.gz"
  BACKUP=".logs/backup-before-replace-$TS.sql.gz"
  ls -1t "$LOGS"/backup-before-replace-*.sql.gz | tail -n +4 | xargs -r rm -f --
fi

FILES_DIR="$APP_ROOT/${DOCROOT:+$DOCROOT/}sites/default/files"
# sudo only when it works without a password (sudo -n true); otherwise everything runs as this user and a
# failed chown becomes a warning in the status.
SUDO=""
if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi
$SUDO mkdir -p "$FILES_DIR"
$SUDO find "$FILES_DIR" -mindepth 1 -maxdepth 1 -name '.dp-new-*' -exec rm -rf {} +   # staging of a killed run
FILES_BACKUP=none
# The files are replaced, not overlaid: back up what is there first, the same way as the database.
if [ -n "$($SUDO find "$FILES_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  step backup-files
  part="$LOGS/files-before-replace-$TS.tgz.part"
  PARTS+=("$part")
  $SUDO tar -czf "$part" -C "$FILES_DIR" . || fail "the files backup failed: nothing was changed"
  $SUDO tar -tzf "$part" > /dev/null || fail "the files backup is not a valid archive: nothing was changed"
  $SUDO mv -f "$part" "$LOGS/files-before-replace-$TS.tgz"
  FILES_BACKUP=".logs/files-before-replace-$TS.tgz"
  ls -1t "$LOGS"/files-before-replace-*.tgz | tail -n +4 | xargs -r $SUDO rm -f --
fi

if [ -n "$TABLES" ]; then
  step drop-tables
  # shellcheck disable=SC2086 # one table name per word
  { echo 'SET FOREIGN_KEY_CHECKS=0;'; printf 'DROP TABLE IF EXISTS `%s`;\n' $TABLES; echo 'SET FOREIGN_KEY_CHECKS=1;'; } | sql
fi

step import-database
gzip -dc "$WORK/$DB_FILE" | sql

step restore-files
# Extracted into a staging folder first (a broken archive changes nothing), then the folder's contents are
# swapped: files that exist only on the app do not stay behind. The folder itself is never renamed, as it
# may be a mounted volume.
STAGE="$FILES_DIR/.dp-new-$JOB"
$SUDO mkdir -p "$STAGE"
$SUDO tar -xzf "$WORK/$FILES_FILE" -C "$STAGE"
NFILES="$(tar -tzf "$WORK/$FILES_FILE" | grep -vc '/$' || true)"
$SUDO find "$FILES_DIR" -mindepth 1 -maxdepth 1 ! -name ".dp-new-$JOB" -exec rm -rf {} +
$SUDO find "$STAGE" -mindepth 1 -maxdepth 1 -exec mv -t "$FILES_DIR" {} +
$SUDO rmdir "$STAGE"
# Only the files folder changes owner. The status folder is outside it, so this user can still write
# the status (a chown of a parent folder once left the add-on waiting for 15 minutes).
WARN=""
$SUDO chown -R www-data:www-data "$FILES_DIR" || WARN="chown of the files folder failed: Drupal may not be able to save uploads"

step cache-rebuild
if [ -x vendor/bin/drush ]; then vendor/bin/drush -y cache:rebuild || WARN="${WARN:+$WARN; }drush cache:rebuild failed"; fi
NTABLES="$(sql -N -e 'SHOW TABLES' | wc -l | tr -d ' ')"

trap - ERR
stop_heartbeat
STATE=ok
STEP=done
EXTRA="$(printf 'tables=%s\nfiles=%s\nbackup=%s\nfiles_backup=%s\n' "$NTABLES" "$NFILES" "$BACKUP" "$FILES_BACKUP")"$'\n'
if [ -n "$WARN" ]; then EXTRA="${EXTRA}warning=$WARN"$'\n'; fi
render
echo "== done: $NTABLES tables, $NFILES files, backups $BACKUP $FILES_BACKUP"
