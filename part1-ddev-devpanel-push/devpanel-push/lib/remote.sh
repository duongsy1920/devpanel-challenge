#!/usr/bin/env bash
#ddev-generated
# Sourced by commands/host/devpanel-push for --setup, --data and --replace: everything that talks to
# DevPanel. Data goes with `devpanel upload` (INVARIANTS F3); the CLI's exec has no server side yet (F1);
# the import is started through the console Command webhook, whose log is public (F5).

# 2: the kit has .devpanel/dp-restore.sh, whose command a --replace prints; the app must have it.
DP_IMPORTER_VERSION=2
CONF="$DDEV_APPROOT/.ddev/devpanel-push.conf"

# ------------------------------------------------------------------ target: .ddev/devpanel-push.conf
# key=value lines (never sourced): workspace, project, and per branch app.<branch>, url.<branch>.
conf_get() {
  [ -f "$CONF" ] || return 0
  tr -d '\r' < "$CONF" | awk -F= -v k="$1" '$1 == k { v = substr($0, length(k) + 2) } END { print v }'
}
is_id() { [[ "$1" =~ ^[0-9a-f]{24}$ ]]; }
is_app_url() { [[ "$1" =~ ^https://[A-Za-z0-9.-]+$ ]]; }

# Questions read from the terminal ($DP_TTY in tests), never from stdin.
open_tty() {
  local tty="${DP_TTY:-/dev/tty}"
  ( : < "$tty" ) 2>/dev/null || return 1
  exec 3<"$tty"
}
ask() {
  local question="$1" default="${2:-}" answer=""
  if [ -n "$default" ]; then printf '%s [%s]: ' "$question" "$default"; else printf '%s: ' "$question"; fi
  IFS= read -r answer <&3 || true
  answer="${answer%$'\r'}"
  answer="${answer#"${answer%%[![:space:]]*}"}"
  answer="${answer%"${answer##*[![:space:]]}"}"
  REPLY="${answer:-$default}"
  echo
}

setup_target() {
  local branch ws app project url list row header
  command -v devpanel >/dev/null 2>&1 || die "the DevPanel CLI (devpanel) is not on PATH: install @devpanel/cli, then run devpanel login."
  open_tty || die "--setup asks questions: run it in a terminal."
  branch="$(git rev-parse --abbrev-ref HEAD)"

  ask "DevPanel workspace ID (console URL /workspaces/<id>)" "${DEVPANEL_WORKSPACE:-$(conf_get workspace)}"
  ws="$REPLY"
  is_id "$ws" || die "\"$ws\" is not a workspace ID (24 hex characters)."
  list="$(devpanel list applications -w "$ws" --status all 2>&1)" \
    || die "devpanel list applications failed: $(printf '%s' "$list" | head -n 1) (if it says Not logged in: devpanel login)"
  printf '%s\n\n' "$list"

  ask "Application ID for branch $branch (first column)" "${DEVPANEL_APP:-$(conf_get "app.$branch")}"
  app="$REPLY"
  is_id "$app" || die "\"$app\" is not an application ID (24 hex characters)."
  row="$(printf '%s\n' "$list" | grep "^$app " | head -n 1 || true)"
  [ -n "$row" ] || die "application $app is not in workspace $ws (see the list above)."
  # Column offsets of the CLI's table (src/commands/list-applications.ts: ID 26, STATUS 12, then PROJECT ID).
  header="$(printf '%s\n' "$list" | grep '^ID ' | head -n 1 || true)"
  if [ "${header:42:10}" = "PROJECT ID" ]; then
    project="$(printf '%s' "${row:42:26}" | tr -d ' ')"
  else
    ask "Project ID (the CLI's table changed, type it)" "${DEVPANEL_PROJECT:-$(conf_get project)}"
    project="$REPLY"
  fi
  is_id "$project" || die "\"$project\" is not a project ID (24 hex characters)."

  ask "Application URL, https://<host> (the list cuts long host names)" "${DP_APP_URL:-$(conf_get "url.$branch")}"
  url="${REPLY%/}"
  is_app_url "$url" || die "\"$url\" is not an app URL like https://prod-....devpanel.app (https, no path)."
  exec 3<&-

  {
    echo "# DevPanel target of ddev devpanel-push, written by --setup. IDs are not secrets: commit this file."
    echo "workspace=$ws"
    echo "project=$project"
    if [ -f "$CONF" ]; then
      tr -d '\r' < "$CONF" | awk -F= -v a="app.$branch" -v u="url.$branch" '$1 ~ /^(app|url)\./ && $1 != a && $1 != u'
    fi
    echo "app.$branch=$app"
    echo "url.$branch=$url"
  } > "$CONF.tmp"
  mv "$CONF.tmp" "$CONF"
  echo "Saved .ddev/devpanel-push.conf for branch $branch. Commit it:"
  echo "  git add .ddev/devpanel-push.conf && git commit -m \"DevPanel target\""
}

# ------------------------------------------------------------------ --data and --replace
DP_CONSOLE="${DP_CONSOLE_URL:-https://console.devpanel.com}"
DP_COMMAND="sh /var/www/html/.devpanel/dp-import.sh"
TOKEN_FILE="${DP_CMD_TOKEN_FILE:-$HOME/.devpanel/cmd-token.txt}"
WORKDIR=".devpanel/dumps"
JOB=""
STATUS_TMP=""
LOG_URL=""
FINAL=0   # 1 once the status file showed a final state (ok, error, refused)

ship_data() {
  local jobmode=load rc=0 wh=0
  [ "$1" = replace ] && jobmode=replace
  preflight_data
  [ "$jobmode" != replace ] || confirm_replace
  JOB="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
  trap remove_local_files EXIT
  trap 'echo >&2; echo "Interrupted. An import that already started keeps running on the app, and its status file stays public until the next importer run (ddev devpanel-push --data or --replace), which deletes status files older than one hour." >&2; exit 130' INT TERM
  echo "==> Target: $APP_HOST (app $APP, project $PROJECT, workspace $WS)"
  export_data "$jobmode"
  upload_data
  echo "==> Starting the import on the app (console Command webhook)"
  call_webhook || wh=$?
  # Only a 4xx answer proves the console did not take the command. Without an answer (a timeout, a dropped
  # connection, a 5xx) the import may be running: the status file says what happened.
  [ "$wh" != 2 ] || die "the console refused the Command webhook call (above): nothing was imported. The uploads stay in the app root until the next importer run, which deletes uploads older than one hour."
  [ "$wh" = 0 ] || echo "    No answer from the console (above): the import may have started anyway; reading its status file." >&2
  echo "    Webhook log, a pointer only (public, often empty; the importer prints nothing): ${LOG_URL:-no log_detail in the answer}"
  wait_for_result || rc=1
  # The cleanup call runs the same importer. Sent before a final state, it could find this job's upload
  # still waiting and start the import itself, after this command reported that nothing happened.
  if [ "$FINAL" = 1 ]; then
    delete_status
  else
    echo "The result is unknown: the import may still start, or still be running, on the app. No cleanup call was sent, since it would run the same importer; see .logs/dp-import-*.log on the app (Code Server). The next importer run deletes this status file once it is older than one hour." >&2
  fi
  return "$rc"
}

remove_local_files() {
  [ -z "$JOB" ] || rm -f "$DDEV_APPROOT/$WORKDIR/dp-$JOB-"*
  [ -z "$STATUS_TMP" ] || rm -f "$STATUS_TMP"
}

preflight_data() {
  local list tdir deployed
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not a git repository."
  [ -z "$(git ls-files -- .devpanel/dumps)" ] \
    || die "this repository still tracks .devpanel/dumps: run a plain 'ddev devpanel-push' first; it stops tracking them."
  git check-ignore -q "$WORKDIR/probe" \
    || die ".devpanel/dumps is not git-ignored: run a plain 'ddev devpanel-push' first; it adds the .gitignore lines."
  BRANCH="$(git rev-parse --abbrev-ref HEAD)"
  WS="${DEVPANEL_WORKSPACE:-$(conf_get workspace)}"
  PROJECT="${DEVPANEL_PROJECT:-$(conf_get project)}"
  APP="${DEVPANEL_APP:-$(conf_get "app.$BRANCH")}"
  APP_URL="${DP_APP_URL:-$(conf_get "url.$BRANCH")}"
  APP_URL="${APP_URL%/}"
  if ! is_id "$WS" || ! is_id "$PROJECT" || ! is_id "$APP" || ! is_app_url "$APP_URL"; then
    die "no complete DevPanel target for branch $BRANCH in .ddev/devpanel-push.conf: run ddev devpanel-push --setup."
  fi
  APP_HOST="${APP_URL#https://}"
  # The app runs the importer from git: it must be on the branch the app deploys. MSYS_NO_PATHCONV: Git Bash
  # rewrites "origin/x:a/b" into "origin\x;a\b" for native programs such as git.exe.
  deployed="$(MSYS_NO_PATHCONV=1 git show "origin/$BRANCH:.devpanel/dp-import.bash" 2>/dev/null \
    | sed -n 's/^IMPORTER_VERSION=//p' | head -n 1 || true)"
  [ "$deployed" = "$DP_IMPORTER_VERSION" ] \
    || die "origin/$BRANCH does not have importer $DP_IMPORTER_VERSION (.devpanel/dp-import.bash): run a plain 'ddev devpanel-push' and wait for the deploy."
  command -v devpanel >/dev/null 2>&1 || die "the DevPanel CLI (devpanel) is not on PATH: install @devpanel/cli, then run devpanel login."
  command -v curl >/dev/null 2>&1 || die "curl is not on PATH."
  [ -s "$TOKEN_FILE" ] \
    || die "no Command Access Token in $TOKEN_FILE: create one in the console (Account > Command Access Token) and save it there, on one line."
  tdir="$(cd "$(dirname "$TOKEN_FILE")" && pwd -P)"
  case "$tdir/" in
    "$(pwd -P)/"*) die "the token file $TOKEN_FILE is inside this git repository: keep it outside, e.g. ~/.devpanel/cmd-token.txt." ;;
  esac
  # devpanel upload needs a running app (INVARIANTS F3); the default filter lists running apps only.
  list="$(devpanel list applications -w "$WS" --status deployed 2>&1)" \
    || die "devpanel list applications failed: $(printf '%s' "$list" | head -n 1) (if it says Not logged in: devpanel login)"
  printf '%s\n' "$list" | grep -q "^$APP " \
    || die "app $APP is not running (paused, not deployed, or in another workspace): start it in the console; devpanel upload needs a running app."
}

confirm_replace() {
  open_tty || die "--replace needs a terminal: you type the app's host name to confirm."
  echo "This REPLACES the database and files of $APP_HOST (app $APP)."
  echo "The app first backs up its current database to .logs/backup-before-replace-<time>.sql.gz."
  ask "Type the app host name to continue"
  exec 3<&-
  [ "$REPLY" = "$APP_HOST" ] || die "the confirmation did not match $APP_HOST: nothing was sent."
}

export_data() {
  local files_dir="${DDEV_DOCROOT:+$DDEV_DOCROOT/}sites/default/files" f
  DB_FILE="dp-$JOB-db.sql.gz"
  FILES_FILE="dp-$JOB-files.tgz"
  JOB_FILE="dp-$JOB-job.txt"
  mkdir -p "$WORKDIR"
  echo "==> Exporting the database"
  ddev export-db --gzip=true --file="$WORKDIR/$DB_FILE"
  echo "==> Archiving $files_dir (Drupal rebuilds styles, css, js and php itself)"
  ddev mutagen sync >/dev/null 2>&1 || true
  ddev exec tar -czf "$WORKDIR/$FILES_FILE" -C "$files_dir" --exclude=./styles --exclude=./css --exclude=./js --exclude=./php .
  # Written in the web container: on macOS/Windows Mutagen brings it to this machine (AI-NOTES #1).
  ddev mutagen sync >/dev/null 2>&1 || true
  for f in "$DB_FILE" "$FILES_FILE"; do
    [ -s "$WORKDIR/$f" ] || die "$WORKDIR/$f was not created (or not synced to this machine)."
    echo "    $f: $(( ($(wc -c < "$WORKDIR/$f") + 1048575) / 1048576 )) MB"
  done
  {
    echo "version=1"
    echo "job=$JOB"
    echo "mode=$1"
    echo "docroot=$DDEV_DOCROOT"
    echo "db=$DB_FILE"
    echo "db_sha256=$(sha256sum "$WORKDIR/$DB_FILE" | cut -d' ' -f1)"
    echo "files=$FILES_FILE"
    echo "files_sha256=$(sha256sum "$WORKDIR/$FILES_FILE" | cut -d' ' -f1)"
  } > "$WORKDIR/$JOB_FILE"
}

upload_data() {
  local f
  # The job file goes last, so the importer never sees a job before its data.
  for f in "$DB_FILE" "$FILES_FILE" "$JOB_FILE"; do
    echo "==> devpanel upload $f"
    devpanel upload "$WORKDIR/$f" -w "$WS" -p "$PROJECT" -a "$APP" \
      || die "devpanel upload failed for $f: nothing was imported. Files already uploaded stay in the app root until the next importer run, which deletes uploads older than one hour."
  done
}

# The token reaches curl as a config on stdin, from the printf builtin: never as an argument (visible
# to every process on the machine), never in a file, never in the output.
# Returns 0 when the console took the command; 2 when it was not taken (a 4xx answer, or no valid token, so
# nothing was sent); 1 without an answer (timeout, dropped connection, 5xx), when the command may have run.
call_webhook() {
  local token="" resp rc=0 bad='[[:space:]"\\]' refused='returned error: 4[0-9][0-9]'
  IFS= read -r token < "$TOKEN_FILE" || true
  token="${token%$'\r'}"
  if [ -z "$token" ] || [[ $token =~ $bad ]]; then
    echo "Error: $TOKEN_FILE must hold only the Command Access Token, on one line." >&2
    return 2
  fi
  resp="$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl -sS --fail-with-body --max-time 60 -K - -X POST -H 'Content-Type: application/json' \
        --data "{\"command\":\"$DP_COMMAND\"}" "$DP_CONSOLE/webhooks/applications/$APP/command" 2>&1)" || rc=$?
  token=""
  if [ "$rc" != 0 ]; then
    printf '%s\n' "$resp" | head -n 3 >&2
    # --fail-with-body: an HTTP error answer is exit 22 with curl's "The requested URL returned error: <code>".
    if [ "$rc" = 22 ] && [[ $resp =~ $refused ]]; then return 2; fi
    return 1
  fi
  # The webhook answers at once with only {"log_detail": "<URL ending in /cli-logs/<time>.log>"}, slashes
  # sometimes JSON-escaped (https:\/\/...). A pointer, often empty or 404: the result is the status file.
  LOG_URL="$(printf '%s' "$resp" | tr -d '\r\n' \
    | sed -n 's/.*"log_detail"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | sed 's#\\/#/#g' || true)"
}

# GET on the app; prints the HTTP code (000 when unreachable). DP_RESOLVE_IP pins the app host to an
# address for machines that cannot resolve *.devpanel.app.
app_get() {
  local code
  code="$(curl -sS -o "$1" -w '%{http_code}' --max-time 20 -H 'Cache-Control: no-cache' \
    ${DP_RESOLVE_IP:+--resolve "$APP_HOST:443:$DP_RESOLVE_IP"} "$2" 2>/dev/null)" || true
  printf '%s' "${code:-000}"
}
st() { sed -n "s/^$1=//p" "$STATUS_TMP" | tr -d '\r' | head -n 1; }

# The one command that puts back the backups of this run: both carry the same time stamp.
restore_command() {
  local b
  b="$(st backup)"
  if [ -z "$b" ] || [ "$b" = none ]; then b="$(st files_backup)"; fi
  [[ $b =~ -before-replace-([0-9]{8}-[0-9]{6})\. ]] || return 0
  printf 'sh /var/www/html/.devpanel/dp-restore.sh %s' "${BASH_REMATCH[1]}"
}

# After a failure that came after a backup: where the way back is.
rollback_hint() {
  local b f kept=""
  b="$(st backup)"
  f="$(st files_backup)"
  if [ -n "$b" ] && [ "$b" != none ]; then kept="database $b"; fi
  if [ -n "$f" ] && [ "$f" != none ]; then kept="${kept:+$kept, }files $f"; fi
  [ -n "$kept" ] || return 0
  echo "Rollback: the app kept its state from before this run ($kept)." >&2
  echo "    To restore it, in the app's Code Server terminal: $(restore_command)" >&2
}

wait_for_result() {
  local url="$APP_URL/dp-import-status/$JOB.txt" interval="${DP_POLL_INTERVAL:-3}" timeout="${DP_IMPORT_TIMEOUT:-1800}"
  local stall="${DP_IMPORT_STALL:-180}" start_timeout="${DP_START_TIMEOUT:-300}"
  local start now code seen=0 step="" beat="" beat_at warned=0 backup
  STATUS_TMP="$(mktemp)"
  start="$(date +%s)"
  beat_at="$start"
  echo "==> Waiting for the result"
  while :; do
    now="$(date +%s)"
    code="$(app_get "$STATUS_TMP" "$url")"
    if [ "$code" = 200 ]; then
      seen=1
      if [ "$(st step)" != "$step" ]; then step="$(st step)"; echo "    $step"; fi
      if [ "$(st beat)" != "$beat" ]; then beat="$(st beat)"; beat_at="$now"; fi
      case "$(st state)" in
        ok|error|refused) FINAL=1 ;;
      esac
      case "$(st state)" in
        ok)
          echo "Import OK: $(st tables) tables, $(st files) files (importer $(st importer), mode $(st mode))."
          backup="$(st backup)"
          if [ -n "$backup" ] && [ "$backup" != none ]; then echo "    Backup of the previous database on the app: $backup"; fi
          backup="$(st files_backup)"
          if [ -n "$backup" ] && [ "$backup" != none ]; then echo "    Backup of the previous files on the app: $backup"; fi
          if [ -n "$(restore_command)" ]; then echo "    To undo it, in the app's Code Server terminal: $(restore_command)"; fi
          if [ -n "$(st warning)" ]; then echo "    Warning: $(st warning)"; fi
          return 0 ;;
        error|refused)   # refused: the importer said no on purpose and exited 0; for this command it is still a stop
          echo "Error: the import failed at step $(st step): $(st message)" >&2
          rollback_hint
          return 1 ;;
      esac
      if [ $((now - beat_at)) -gt "$stall" ]; then
        echo "Error: the importer stopped responding at step $step (no heartbeat for ${stall}s): see .logs/dp-import-*.log on the app (Code Server)." >&2
        return 1
      fi
    elif [ "$code" = 404 ]; then
      if [ "$seen" = 1 ]; then echo "Error: the status file disappeared during the import: see .logs/dp-import-*.log on the app." >&2; return 1; fi
      if [ $((now - start)) -gt "$start_timeout" ]; then
        echo "Error: the import did not start within ${start_timeout}s. Check the webhook log above, and that the app has .devpanel/dp-import.sh (plain push, then wait for the deploy)." >&2
        return 1
      fi
    elif [ "$warned" = 0 ]; then
      warned=1
      echo "    Cannot read $url (HTTP $code). If this machine cannot resolve *.devpanel.app, set DP_RESOLVE_IP to the ingress address." >&2
    fi
    if [ $((now - start)) -gt "$timeout" ]; then echo "Error: no result after ${timeout}s (last step: ${step:-none})." >&2; return 1; fi
    sleep "$interval"
  done
}

# The status file is public: after the final read, a run without a job deletes it; confirm it is gone.
delete_status() {
  local url="$APP_URL/dp-import-status/$JOB.txt" end wh=0
  echo "==> Deleting the status file on the app"
  call_webhook >/dev/null || wh=$?
  if [ "$wh" = 2 ]; then
    echo "Warning: the console refused the cleanup call; the importer deletes status files older than one hour on its next run." >&2
    return 0
  fi
  # Without an answer the cleanup may have run all the same: the status URL tells.
  [ "$wh" = 0 ] || echo "    No answer from the console (above): checking whether the cleanup ran anyway." >&2
  end=$(( $(date +%s) + ${DP_CLEANUP_TIMEOUT:-120} ))
  while [ "$(date +%s)" -le "$end" ]; do
    if [ "$(app_get "$STATUS_TMP" "$url")" = 404 ]; then echo "    deleted"; return 0; fi
    sleep "${DP_POLL_INTERVAL:-3}"
  done
  echo "Warning: $url still answers; the importer deletes status files older than one hour on its next run." >&2
}
