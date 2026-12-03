'use strict';
// Sandbox for the add-on's tests: a throwaway DDEV-like site with a bare git remote, a fake DevPanel app
// root (what /var/www/html holds on the app), and stub commands first on PATH that record every call.
// sandbox() refuses to start unless every external command the add-on uses resolves to a stub, so no
// test can reach DevPanel, the network, a database or the real ddev.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ADDON = path.resolve(__dirname, '..');
const KIT = path.join(ADDON, 'devpanel-push', 'drupal');
const STUBBED = ['ddev', 'devpanel', 'curl', 'mysql', 'mysqldump', 'sudo', 'composer', 'drush'];
const WIN = process.platform === 'win32';
const posix = (p) => p.replace(/\\/g, '/');

// Fake DevPanel IDs (24 hex characters, like the real ones).
const IDS = { ws: '0123456789abcdef01234567', project: '89abcdef0123456789abcdef', app: 'fedcba9876543210fedcba98' };
const APP_HOST = 'prod-0000-test-app-abcdefgh.devpanel.app';

let shellCache;
/** Git Bash without its launcher: usr\bin\bash.exe keeps PATH as given, while bin\bash.exe puts
 * /mingw64/bin (the real curl) in front of the stubs. */
function shell() {
  if (shellCache) return shellCache;
  if (!WIN) return (shellCache = { bash: 'bash', sh: 'sh', sysPath: ['/usr/bin', '/bin'] });
  for (const dir of (process.env.PATH || '').split(';')) {
    if (!dir || !fs.existsSync(path.join(dir, 'git.exe'))) continue;
    let d = dir;
    for (let i = 0; i < 4; i++, d = path.dirname(d)) {
      const usrBin = path.join(d, 'usr', 'bin');
      if (fs.existsSync(path.join(usrBin, 'bash.exe'))) {
        return (shellCache = { bash: path.join(usrBin, 'bash.exe'), sh: path.join(usrBin, 'sh.exe'), sysPath: [path.join(d, 'cmd'), usrBin] });
      }
    }
  }
  throw new Error('Git for Windows not found: install it; its usr\\bin\\bash.exe runs these tests');
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: posix(path.join(os.tmpdir(), 'dp-push-no-gitconfig')),
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid' };

function sandbox() {
  const sh = shell();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-push-'));
  const d = (...p) => { const x = path.join(root, ...p); fs.mkdirSync(x, { recursive: true }); return x; };
  d('home', '.devpanel');
  const sb = { root, bin: d('bin'), handlers: d('handlers'), calls: d('calls'), home: d('home'), site: path.join(root, 'site'),
    remote: path.join(root, 'remote.git'), app: d('app'), db: d('db'), tty: path.join(root, 'tty') };
  for (const name of STUBBED) {
    fs.copyFileSync(path.join(__dirname, 'stub'), path.join(sb.bin, name));
    fs.chmodSync(path.join(sb.bin, name), 0o755);
  }
  sb.env = {
    PATH: [sb.bin, ...sh.sysPath].join(path.delimiter), HOME: posix(sb.home), SystemRoot: process.env.SystemRoot || '',
    ...GIT_ENV, STUB_CALLS: posix(sb.calls), STUB_HANDLERS: posix(sb.handlers), FAKE_APP_ROOT: posix(sb.app),
    FAKE_DB: posix(sb.db), DDEV_APPROOT: posix(sb.site), DDEV_DOCROOT: 'web', DDEV_PROJECT: 'demo',
    DDEV_PHP_VERSION: '8.4', DP_TTY: posix(sb.tty), DP_POLL_INTERVAL: '0.2', DP_IMPORT_STALL: '2',
    DP_IMPORT_TIMEOUT: '20', DP_START_TIMEOUT: '3', DP_CLEANUP_TIMEOUT: '3',
  };
  // Every external command must be a stub before anything runs.
  // Compared inside bash, where both sides have the same form (Git Bash shows %TEMP% as /tmp).
  const probe = spawnSync(sh.bash, ['-c', [
    'stubs="$(cd "$1" && pwd -P)"; shift',
    'for c in "$@"; do p="$(command -v "$c" || true)"',
    '  if [ -n "$p" ] && [ "$(cd "$(dirname "$p")" && pwd -P)" = "$stubs" ]; then echo "ok $c"; else echo "BAD $c -> ${p:-not found}"; fi',
    'done'].join('\n'), 'probe', posix(sb.bin), ...STUBBED], { env: sb.env, encoding: 'utf8' });
  const bad = probe.stdout.split(/\r?\n/).filter((l) => !l.startsWith('ok ') && l.trim());
  if (probe.status !== 0 || bad.length || !probe.stdout.includes(`ok ${STUBBED[STUBBED.length - 1]}`)) {
    throw new Error(`sandbox unsafe, a real command could run: ${bad.join('; ') || probe.stderr}`);
  }
  sb.handler = (name, body) => fs.writeFileSync(path.join(sb.handlers, name), `${body.trim()}\n`);
  sb.calls_ = () => fs.readdirSync(sb.calls).filter((f) => f.endsWith('.args')).sort().map((f) => {
    const base = f.slice(0, -5);
    const args = fs.readFileSync(path.join(sb.calls, f), 'utf8').split('\n');
    args.pop();
    return { n: Number(base.slice(0, 4)), name: base.slice(5), args, stdin: fs.readFileSync(path.join(sb.calls, `${base}.stdin`), 'utf8') };
  });
  sb.run = (file, args = [], { env = {}, cwd = sb.site, input = '' } = {}) =>
    spawnSync(sh.bash, [posix(file), ...args], { cwd, env: { ...sb.env, ...env }, input, encoding: 'utf8', timeout: 120000 });
  sb.bash = (script, { env = {}, cwd = sb.root } = {}) =>
    spawnSync(sh.bash, ['-c', script], { cwd, env: { ...sb.env, ...env }, encoding: 'utf8', timeout: 60000 });
  sb.cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return sb;
}

// ------------------------------------------------------------------ fake DevPanel app (/var/www/html)

const DB_ENV = { DB_HOST: 'db', DB_PORT: '3306', DB_USER: 'site', DB_PASSWORD: 'pw', DB_NAME: 'site' };

/** The app as a deploy leaves it: the kit in .devpanel/, Drupal files folder, vendor/bin/drush. */
function makeApp(sb) {
  fs.cpSync(KIT, path.join(sb.app, '.devpanel'), { recursive: true });
  fs.mkdirSync(path.join(sb.app, 'web', 'sites', 'default', 'files'), { recursive: true });
  fs.mkdirSync(path.join(sb.app, 'vendor', 'bin'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'stub'), path.join(sb.app, 'vendor', 'bin', 'drush'));
  fs.chmodSync(path.join(sb.app, 'vendor', 'bin', 'drush'), 0o755);
  defaultAppHandlers(sb);
}

function defaultAppHandlers(sb) {
  sb.handler('mysql', `
# mysql stub: the fake database is $FAKE_DB/tables, one table per line.
case " $* " in *"SHOW TABLES"*) cat "$FAKE_DB/tables" 2>/dev/null; exit 0 ;; esac
sql="$(cat)"
case "$sql" in
  *"DROP TABLE"*) : > "$FAKE_DB/tables" ;;
  *) [ ! -f "$FAKE_DB/import-fails" ] || { echo "ERROR 1064 (42000): fake import error" >&2; exit 1; }
     printf 'node\\nusers\\n' > "$FAKE_DB/tables" ;;
esac`);
  sb.handler('mysqldump', `
[ ! -f "$FAKE_DB/dump-fails" ] || exit 1
[ ! -f "$FAKE_DB/dump-empty" ] || exit 0
# Dies half-way: part of a dump, then an error.
[ ! -f "$FAKE_DB/dump-truncated" ] || { printf -- '-- fake dump\\nCREATE TABLE \`node\` (nid int);\\nINSERT INTO'; exit 1; }
printf -- '-- fake dump\\nCREATE TABLE \`node\` (nid int);\\n'`);
  sb.handler('sudo', `
# sudo stub: -n is required, a password prompt would hang the webhook. Ownership cannot be reproduced
# on Windows, so chown is only recorded; any other command runs.
[ "\${1:-}" = "-n" ] || { echo "sudo stub: called without -n" >&2; exit 1; }
[ ! -f "$FAKE_DB/sudo-denied" ] || { echo "sudo: a password is required" >&2; exit 1; }
shift
[ "$1" = chown ] && exit 0
if [ -f "$FAKE_DB/files-backup-fails" ] && [ "$1" = tar ] && [[ "$*" == *files-before-replace* ]]; then exit 1; fi
exec "$@"`);
}

/** What `ddev devpanel-push --data|--replace` leaves in the app root after its three uploads. */
function makeUpload(sb, { mode = 'load', docroot = 'web', version = '1', badSha = false, files = { 'logo.png': 'png' } } = {}) {
  const id = crypto.randomBytes(16).toString('hex');
  const db = zlib.gzipSync('CREATE TABLE `node` (nid int);\nINSERT INTO `node` VALUES (1);\n');
  const src = fs.mkdtempSync(path.join(sb.root, 'files-'));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
    fs.writeFileSync(path.join(src, name), content);
  }
  const tgz = path.join(sb.app, `dp-${id}-files.tgz`);
  // A relative archive name: GNU tar reads "C:/..." as host:path, a remote archive.
  const t = sb.bash(`tar -czf "dp-${id}-files.tgz" -C "${posix(src)}" .`, { cwd: sb.app });
  if (t.status !== 0) throw new Error(`tar: ${t.stderr}`);
  fs.writeFileSync(path.join(sb.app, `dp-${id}-db.sql.gz`), db);
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  fs.writeFileSync(path.join(sb.app, `dp-${id}-job.txt`), [`version=${version}`, `job=${id}`, `mode=${mode}`,
    `docroot=${docroot}`, `db=dp-${id}-db.sql.gz`, `db_sha256=${badSha ? '0'.repeat(64) : sha(db)}`,
    `files=dp-${id}-files.tgz`, `files_sha256=${sha(fs.readFileSync(tgz))}`, ''].join('\n'));
  return id;
}

/** Runs the importer the way the Command webhook does: sh /var/www/html/.devpanel/dp-import.sh */
function runImporter(sb, env = {}) {
  return spawnSync(shell().sh, [posix(path.join(sb.app, '.devpanel', 'dp-import.sh'))],
    { cwd: sb.app, env: { ...sb.env, ...DB_ENV, DP_IMPORT_BEAT: '1', ...env }, encoding: 'utf8', timeout: 60000 });
}

const parseStatus = (text) => Object.fromEntries(text.trim().split(/\r?\n/).filter(Boolean).map((l) => {
  const i = l.indexOf('=');
  return [l.slice(0, i), l.slice(i + 1)];
}));
function statusOf(sb, id, docroot = 'web') {
  const f = path.join(sb.app, docroot, 'dp-import-status', `${id}.txt`);
  return fs.existsSync(f) ? parseStatus(fs.readFileSync(f, 'utf8')) : null;
}

// ------------------------------------------------------------------ fake DDEV site with a git remote

/** The table `devpanel list applications` prints (column widths from src/commands/list-applications.ts). */
function listTable(rows) {
  const col = (s, w) => (s ?? '-').substring(0, w).padEnd(w);
  const header = [col('ID', 26), col('STATUS', 12), col('PROJECT ID', 26), col('NAME', 32), col('URL', 42),
    col('DEPLOYED BY', 30), col('DEPLOYED AT', 16)].join('  ');
  return ['', header, '-'.repeat(header.length), ...rows.map((r) => [col(r.id, 26), col(r.status || 'Deployed', 12),
    col(r.project, 26), col(r.name || 'main / demo', 32), col(r.url, 42), col('someone@example.invalid', 30),
    col('2026-12-01 10:00', 16)].join('  '))].join('\n');
}

/** A Drupal site in git (docroot web) with the add-on installed the way `ddev add-on get` does it. */
function makeSite(sb, { trackedDumps = false } = {}) {
  const site = sb.site;
  const put = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(site, rel)), { recursive: true });
    fs.writeFileSync(path.join(site, rel), content);
  };
  put('.gitignore', '/vendor/\n/web/sites/*/files/\n');
  put('web/sites/default/settings.php', '<?php\n');
  put('web/sites/default/files/logo.png', 'png');
  put('web/sites/default/files/styles/thumb/logo.png', 'derived');
  if (trackedDumps) {
    put('.devpanel/dumps/db.sql.tgz', 'old dump');
    put('.devpanel/dumps/files.tgz', 'old files');
    put('.devpanel/dumps/replace-token', 'old-token');
  }
  const files = fs.readFileSync(path.join(ADDON, 'install.yaml'), 'utf8').split('\n')
    .map((l) => /^\s+-\s+(\S+)\s*$/.exec(l)).filter(Boolean).map((m) => m[1]);
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(site, '.ddev', rel)), { recursive: true });
    fs.copyFileSync(path.join(ADDON, rel), path.join(site, '.ddev', rel));
  }
  git(sb.root, 'init', '-q', '--bare', '-b', 'main', sb.remote);
  git(site, 'init', '-q', '-b', 'main');
  git(site, 'add', '-A');
  if (trackedDumps) git(site, 'add', '-f', '.devpanel/dumps');
  git(site, 'commit', '-q', '-m', 'site');
  git(site, 'remote', 'add', 'origin', sb.remote);
  git(site, 'push', '-q', '-u', 'origin', 'main');
}

function writeConf(sb, { url = `https://${APP_HOST}` } = {}) {
  fs.writeFileSync(path.join(sb.site, '.ddev', 'devpanel-push.conf'),
    `workspace=${IDS.ws}\nproject=${IDS.project}\napp.main=${IDS.app}\nurl.main=${url}\n`);
}

const HOST_COMMAND = path.join(ADDON, 'commands', 'host', 'devpanel-push');

module.exports = { ADDON, KIT, IDS, APP_HOST, DB_ENV, posix, shell, git, sandbox, makeApp, makeUpload, runImporter,
  parseStatus, statusOf, listTable, makeSite, writeConf, HOST_COMMAND };
