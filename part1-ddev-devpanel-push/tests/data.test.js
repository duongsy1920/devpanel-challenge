'use strict';
// `ddev devpanel-push --data | --replace`: export, devpanel upload, Command webhook, status, cleanup.
// Integrated: the upload stub copies into the fake app, the webhook stub runs the real importer there,
// and the status URL serves the status file the importer wrote. Only the network and the database are fake.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { IDS, APP_HOST, sandbox, makeSite, makeApp, writeConf, listTable, posix, git } = require('./helpers.js');

const TOKEN = `test-token-${crypto.randomBytes(8).toString('hex')}`;
const WEBHOOK = `https://console.devpanel.com/webhooks/applications/${IDS.app}/command`;
let sb;
afterEach(() => { if (sb) sb.cleanup(); sb = null; });

function prepare({ plainPush = true, conf = true, trackedDumps = false, deployed = true, tables, oldImporter = false } = {}) {
  sb = sandbox();
  makeSite(sb, { trackedDumps });
  if (plainPush) {
    const r = sb.run(hostCmd());
    assert.strictEqual(r.status, 0, `plain push: ${r.stdout}${r.stderr}`);
  }
  if (oldImporter) {
    // The branch the app deploys carries an importer from an older add-on version.
    const f = path.join(sb.site, '.devpanel', 'dp-import.bash');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^IMPORTER_VERSION=\d+$/m, 'IMPORTER_VERSION=1'));
    git(sb.site, 'commit', '-q', '-am', 'older importer');
    git(sb.site, 'push', '-q', 'origin', 'HEAD');
  }
  makeApp(sb);
  if (conf) writeConf(sb);
  if (tables) fs.writeFileSync(path.join(sb.db, 'tables'), tables.map((t) => `${t}\n`).join(''));
  fs.writeFileSync(path.join(sb.home, '.devpanel', 'cmd-token.txt'), `${TOKEN}\n`);
  const root = posix(sb.root);
  fs.writeFileSync(path.join(sb.root, 'list.txt'), listTable(deployed ? [{ id: IDS.app, project: IDS.project, url: APP_HOST }] : []));
  fs.mkdirSync(path.join(sb.root, 'uploaded'));
  sb.handler('ddev', `
case "$1" in
  export-db) for a in "$@"; do case "$a" in --file=*) f="\${a#--file=}" ;; esac; done
             printf 'CREATE TABLE \`node\` (nid int);\\nINSERT INTO \`node\` VALUES (1);\\n' | gzip > "$f" ;;
  exec) shift; "$@" ;;   # the tar runs here, standing in for the web container
  mutagen) ;;
  *) echo "ddev stub: unexpected $*" >&2; exit 1 ;;
esac`);
  sb.handler('devpanel', `
case "$1" in
  list) cat "${root}/list.txt" ;;
  upload) [ ! -f "${root}/upload-fails" ] || { echo "Upload failed (500)" >&2; exit 1; }
          cp "$2" "$FAKE_APP_ROOT/"; cp "$2" "${root}/uploaded/"
          echo "\\"\${2##*/}\\" imported successfully to \\$APP_ROOT." ;;
  *) echo "devpanel stub: unexpected $*" >&2; exit 1 ;;
esac`);
  integratedCurl();
}
function hostCmd() { return path.join(sb.site, '.ddev', 'commands', 'host', 'devpanel-push'); }

/** Webhook: runs the real importer in the fake app (as user www in /var/www/html). Status: the real file. */
function integratedCurl() {
  sb.handler('curl', `
out=""; prev=""; url=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; url="$a"; done
case "$url" in
  */webhooks/applications/*/command)
    [ ! -f "${posix(sb.root)}/webhook-fails" ] || { echo '{"message":"Unauthorized"}'; echo 'curl: (22) The requested URL returned error: 401' >&2; exit 22; }
    ( cd "$FAKE_APP_ROOT" && DB_HOST=db DB_PORT=3306 DB_USER=site DB_PASSWORD=pw DB_NAME=site DP_IMPORT_BEAT=1 sh .devpanel/dp-import.sh )
    echo "$?" >> "${posix(sb.root)}/importer-exit"   # one line per webhook run: the import, then the cleanup
    # The console ran the command, but its answer never arrived (curl's timeout).
    [ ! -f "${posix(sb.root)}/webhook-no-answer" ] || { echo 'curl: (28) Operation timed out after 60000 milliseconds with 0 bytes received' >&2; exit 28; }
    # The real answer (first webhook test, 30 Nov): only log_detail, here with JSON-escaped slashes.
    echo '{"log_detail": "https:\\/\\/console.devpanel.com\\/cli-logs\\/20261201-172918.log"}' ;;
  */dp-import-status/*)
    f="$FAKE_APP_ROOT/web/dp-import-status/\${url##*/}"
    if [ -f "$f" ]; then cp "$f" "$out"; printf 200; else : > "$out"; printf 404; fi ;;
  *) echo "curl stub: unexpected URL $url" >&2; exit 1 ;;
esac`);
}
/** Webhook does nothing; the status URL answers from a queue (the last entry repeats). */
function scriptedCurl(responses) {
  const q = path.join(sb.root, 'q');
  fs.mkdirSync(q);
  responses.forEach((r, i) => fs.writeFileSync(path.join(q, String(i).padStart(4, '0')), `${r.code}\n${r.body || ''}`));
  sb.handler('curl', `
out=""; prev=""; url=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; url="$a"; done
case "$url" in
  */command) [ ! -f "${posix(sb.root)}/webhook-no-answer" ] || { echo 'curl: (28) Operation timed out after 60000 milliseconds with 0 bytes received' >&2; exit 28; }
             [ ! -f "${posix(sb.root)}/webhook-no-answer-once" ] || { rm -f "${posix(sb.root)}/webhook-no-answer-once"; echo 'curl: (28) Operation timed out after 60000 milliseconds with 0 bytes received' >&2; exit 28; }
             echo '{"log_detail": "https://console.devpanel.com/cli-logs/20261201-172919.log"}' ;;
  */dp-import-status/*)
    q="${posix(q)}"; next="$(ls "$q" | head -n 1)"
    tail -n +2 "$q/$next" > "$out"; head -n 1 "$q/$next" | tr -d '\\n'
    [ "$(ls "$q" | wc -l)" -le 1 ] || rm -f "$q/$next" ;;
esac`);
}

const data = (...args) => sb.run(hostCmd(), args.length ? args : ['--data']);
const calls = (name) => sb.calls_().filter((c) => c.name === name);
const isWebhook = (c) => c.args[c.args.length - 1] === WEBHOOK;
const isStatus = (c) => /\/dp-import-status\//.test(c.args[c.args.length - 1]);
const localDumps = () => fs.readdirSync(path.join(sb.site, '.devpanel', 'dumps')).filter((f) => f.startsWith('dp-'));
const statusFiles = () => {
  const d = path.join(sb.app, 'web', 'dp-import-status');
  return fs.existsSync(d) ? fs.readdirSync(d) : [];
};
const jobOf = () => {
  const f = fs.readdirSync(path.join(sb.root, 'uploaded')).find((x) => x.endsWith('-job.txt'));
  return Object.fromEntries(fs.readFileSync(path.join(sb.root, 'uploaded', f), 'utf8').trim().split('\n').map((l) => l.split('=')));
};

describe('--data: the whole round trip', () => {
  it('exports, uploads database, files and the job last, imports, reports, and deletes the status file', () => {
    prepare();
    const r = data();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Import OK: 2 tables, 1 files/);
    const uploads = calls('devpanel').filter((c) => c.args[0] === 'upload');
    assert.deepStrictEqual(uploads.map((c) => c.args[1].replace(/^.*\/dp-[0-9a-f]{32}-/, '')), ['db.sql.gz', 'files.tgz', 'job.txt']);
    for (const c of uploads) assert.deepStrictEqual(c.args.slice(2), ['-w', IDS.ws, '-p', IDS.project, '-a', IDS.app]);
    const job = jobOf();
    assert.strictEqual(job.mode, 'load');
    assert.strictEqual(job.docroot, 'web');
    assert.strictEqual(job.version, '1');
    assert.ok(!fs.readFileSync(path.join(sb.app, 'web/sites/default/files/logo.png'), 'utf8').includes('derived'));
    assert.ok(!fs.existsSync(path.join(sb.app, 'web/sites/default/files/styles')), 'regenerable styles are left out');
    const webhooks = calls('curl').filter(isWebhook);
    assert.strictEqual(webhooks.length, 2, 'one call to import, one to delete the status file');
    const last = sb.calls_().filter((c) => c.name === 'curl').pop();
    assert.ok(isStatus(last), 'the last call confirms the status file is gone');
    assert.deepStrictEqual(statusFiles(), [], 'no status file left on the app');
    assert.deepStrictEqual(fs.readdirSync(sb.app).filter((f) => f.startsWith('dp-')), [], 'no upload left on the app');
    assert.deepStrictEqual(localDumps(), [], 'local exports deleted');
    assert.ok(r.stdout.includes('https://console.devpanel.com/cli-logs/20261201-172918.log'),
      'the log_detail pointer is shown, unescaped');
    assert.ok(!r.stdout.includes('\\/'), 'no JSON escapes in the output');
  });

  it('the token goes only to the console, only on curl\'s stdin: never in arguments, output or app requests', () => {
    prepare();
    const r = data();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    for (const c of sb.calls_()) assert.ok(!c.args.join(' ').includes(TOKEN), `${c.name} got the token as an argument`);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN), 'the token was printed');
    for (const c of calls('curl')) {
      if (isWebhook(c)) assert.strictEqual(c.stdin, `header = "Authorization: Bearer ${TOKEN}"\n`);
      else assert.ok(isStatus(c) && !c.stdin.includes(TOKEN) && c.args[c.args.length - 1].startsWith(`https://${APP_HOST}/`), c.args.join(' '));
    }
  });

  it('starts the import with one simple command, the only form the webhook runs (INVARIANTS F5)', () => {
    prepare();
    assert.strictEqual(data().status, 0);
    for (const c of calls('curl').filter(isWebhook)) {
      assert.deepStrictEqual(c.args.slice(c.args.indexOf('-X'), c.args.indexOf('-X') + 2), ['-X', 'POST']);
      const body = JSON.parse(c.args[c.args.indexOf('--data') + 1]);
      assert.deepStrictEqual(Object.keys(body), ['command']);
      assert.match(body.command, /^sh \/var\/www\/html\/[A-Za-z0-9_./-]+$/);
    }
  });

  it('DP_RESOLVE_IP adds --resolve to the app requests only', () => {
    prepare();
    const r = sb.run(hostCmd(), ['--data'], { env: { DP_RESOLVE_IP: '51.81.200.179' } });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    for (const c of calls('curl')) {
      const i = c.args.indexOf('--resolve');
      if (isWebhook(c)) assert.strictEqual(i, -1);
      else assert.strictEqual(c.args[i + 1], `${APP_HOST}:443:51.81.200.179`);
    }
  });

  it('names every file with a new 128-bit job id', () => {
    prepare();
    assert.strictEqual(data().status, 0);
    const first = jobOf().job;
    fs.rmSync(path.join(sb.root, 'uploaded'), { recursive: true });
    fs.mkdirSync(path.join(sb.root, 'uploaded'));
    fs.rmSync(path.join(sb.db, 'tables'));
    assert.strictEqual(data().status, 0);
    const second = jobOf().job;
    assert.match(first, /^[0-9a-f]{32}$/);
    assert.match(second, /^[0-9a-f]{32}$/);
    assert.notStrictEqual(first, second);
  });
});

describe('--data: stops before exporting anything', () => {
  const stoppedEarly = (r, re) => {
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    assert.deepStrictEqual(calls('ddev'), [], 'nothing exported');
    assert.ok(!calls('devpanel').some((c) => c.args[0] === 'upload'), 'nothing uploaded');
  };
  it('when the repo still tracks dumps: run a plain push first', () => {
    prepare({ plainPush: false, trackedDumps: true });
    stoppedEarly(data(), /plain 'ddev devpanel-push' first/);
  });
  it('when the code was never pushed with this add-on (no .gitignore lines, no importer)', () => {
    prepare({ plainPush: false });
    stoppedEarly(data(), /plain 'ddev devpanel-push' first/);
  });
  it('when the branch on origin carries an older importer', () => {
    prepare({ oldImporter: true });
    stoppedEarly(data(), /does not have importer 2.*ddev devpanel-push/);
  });
  it('without a target: run --setup', () => {
    prepare({ conf: false });
    stoppedEarly(data(), /--setup/);
  });
  it('when the app is not running (devpanel upload needs a running app)', () => {
    prepare({ deployed: false });
    stoppedEarly(data(), /not running/);
    assert.deepStrictEqual(calls('devpanel')[0].args, ['list', 'applications', '-w', IDS.ws, '--status', 'deployed']);
  });
  it('when the CLI is not logged in', () => {
    prepare();
    sb.handler('devpanel', "echo 'Not logged in. Run `devpanel login` first.' >&2; exit 1");
    stoppedEarly(data(), /devpanel login/);
  });
  it('without a token file, with an empty one, or with one inside the repository', () => {
    prepare();
    const token = path.join(sb.home, '.devpanel', 'cmd-token.txt');
    fs.rmSync(token);
    stoppedEarly(data(), /Account > Command Access Token/);
    fs.writeFileSync(token, '');
    stoppedEarly(data(), /Command Access Token/);
    fs.writeFileSync(path.join(sb.site, 'token.txt'), `${TOKEN}\n`);
    stoppedEarly(sb.run(hostCmd(), ['--data'], { env: { DP_CMD_TOKEN_FILE: posix(path.join(sb.site, 'token.txt')) } }), /inside this git repository/);
  });
});

describe('--data: failures are reported, cleaned up, and exit 1', () => {
  it('a refusal (non-empty database): the importer exits 0, the command exits 1 with the step and message', () => {
    prepare({ tables: ['node'] });
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.deepStrictEqual(fs.readFileSync(path.join(sb.root, 'importer-exit'), 'utf8').trim().split(/\r?\n/), ['0', '0'],
      'both webhook runs (the refused import, then the cleanup) end with exit 0, so the app\'s Activities show no error');
    assert.match(r.stderr, /failed at step check-database: the database is not empty: use ddev devpanel-push --replace/);
    assert.strictEqual(calls('curl').filter(isWebhook).length, 2, 'the cleanup call is sent');
    assert.deepStrictEqual(statusFiles(), []);
    assert.deepStrictEqual(localDumps(), []);
  });
  it('a stale heartbeat is reported as a stall', () => {
    prepare();
    scriptedCurl([{ code: 404 }, { code: 200, body: 'state=running\nstep=import-database\nimporter=1\nmode=load\nbeat=100\n' }]);
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /stopped responding at step import-database/);
    // The cleanup call runs the same importer: without a final state it could start an import of its own.
    assert.strictEqual(calls('curl').filter(isWebhook).length, 1, 'no cleanup call without a final state');
    assert.match(r.stderr, /result is unknown/);
  });
  it('an import that never starts is reported with what to check, and no second call is sent', () => {
    prepare();
    scriptedCurl([{ code: 404 }]);
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /did not start/);
    assert.match(r.stderr, /dp-import\.sh/);
    assert.ok(r.stdout.includes('https://console.devpanel.com/cli-logs/20261201-172919.log'), 'plain log_detail shown too');
    assert.strictEqual(calls('curl').filter(isWebhook).length, 1, 'a second call would find the job and run the import');
  });
  it('a refused webhook call (HTTP 4xx) stops before any polling: nothing was imported', () => {
    prepare();
    fs.writeFileSync(path.join(sb.root, 'webhook-fails'), '');
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Command webhook/);
    assert.match(r.stderr, /nothing was imported/);
    assert.ok(!calls('curl').some(isStatus));
    assert.deepStrictEqual(localDumps(), []);
  });
  it('a webhook call without an answer may still have started the import: it reads the status, never "nothing was imported"', () => {
    prepare();
    fs.writeFileSync(path.join(sb.root, 'webhook-no-answer'), '');
    const r = data();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Import OK: 2 tables, 1 files/);
    assert.doesNotMatch(r.stdout + r.stderr, /nothing was imported/);
    assert.match(r.stderr, /No answer from the console/);
    assert.match(r.stdout, /deleted/, 'the cleanup call gets no answer either, but its effect is checked');
    assert.deepStrictEqual(statusFiles(), []);
  });
  it('without an answer and without a status the result is unknown: no second call, and it says the import may still start', () => {
    prepare();
    scriptedCurl([{ code: 404 }]);
    fs.writeFileSync(path.join(sb.root, 'webhook-no-answer'), '');
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /nothing was imported/);
    assert.match(r.stderr, /may still start/);
    assert.strictEqual(calls('curl').filter(isWebhook).length, 1);
  });
  it('an import still running when the webhook call times out: polling goes on and reports the real result, then cleans up', () => {
    prepare();
    scriptedCurl([{ code: 404 },
      { code: 200, body: 'state=running\nstep=import-database\nimporter=1\nmode=load\nbeat=100\n' },
      { code: 200, body: 'state=ok\nstep=done\nimporter=1\nmode=load\nbeat=101\ntables=2\nfiles=1\nbackup=none\nfiles_backup=none\n' },
      { code: 404 }]);
    fs.writeFileSync(path.join(sb.root, 'webhook-no-answer-once'), '');
    const r = data();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /No answer from the console/);
    assert.match(r.stdout, /import-database[\s\S]*Import OK: 2 tables, 1 files/);
    assert.strictEqual(calls('curl').filter(isWebhook).length, 2, 'state=ok is final: the cleanup call is sent');
    assert.match(r.stdout, /deleted/);
  });
  it('the connection drops while polling, after the import finished: the result is unknown and no second call is sent', () => {
    prepare();
    scriptedCurl([{ code: 404 },
      { code: 200, body: 'state=running\nstep=cache-rebuild\nimporter=1\nmode=load\nbeat=100\n' },
      { code: '000' }]);
    const r = sb.run(hostCmd(), ['--data'], { env: { DP_IMPORT_TIMEOUT: '3' } });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Cannot read .*HTTP 000/);
    assert.match(r.stderr, /no result after 3s \(last step: cache-rebuild\)/);
    assert.match(r.stderr, /result is unknown/);
    assert.strictEqual(calls('curl').filter(isWebhook).length, 1);
  });
  it('a failed upload stops before the webhook', () => {
    prepare();
    fs.writeFileSync(path.join(sb.root, 'upload-fails'), '');
    const r = data();
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /devpanel upload failed/);
    assert.deepStrictEqual(calls('curl'), []);
    assert.deepStrictEqual(localDumps(), []);
  });
});

describe('--replace', () => {
  const replace = (typed) => {
    if (typed !== undefined) fs.writeFileSync(sb.tty, `${typed}\n`);
    return sb.run(hostCmd(), ['--replace'], { env: typed === undefined ? { DP_TTY: posix(path.join(sb.root, 'no-tty')) } : {} });
  };
  it('a wrong confirmation stops before anything is exported', () => {
    prepare({ tables: ['node'] });
    const r = replace('prod-other.devpanel.app');
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /did not match/);
    assert.deepStrictEqual(calls('ddev'), []);
  });
  it('without a terminal it stops', () => {
    prepare({ tables: ['node'] });
    const r = replace(undefined);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /terminal/);
    assert.deepStrictEqual(calls('ddev'), []);
  });
  it('a failure after the DROP prints a Rollback line with both backup names and the one command that restores them', () => {
    prepare({ tables: ['node', 'users'] });
    fs.writeFileSync(path.join(sb.app, 'web', 'sites', 'default', 'files', 'app-only.txt'), 'x');
    fs.writeFileSync(path.join(sb.db, 'import-fails'), '');
    const r = replace(APP_HOST);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /failed at step import-database/);
    assert.match(r.stderr, /Rollback: .*\.logs\/backup-before-replace-(\d{8}-\d{6})\.sql\.gz.*\.logs\/files-before-replace-\1\.tgz.*\n.*Code Server terminal: sh \/var\/www\/html\/\.devpanel\/dp-restore\.sh \1$/m);
    assert.strictEqual(calls('curl').filter(isWebhook).length, 2, 'state=error is final: the cleanup call is sent');
    assert.deepStrictEqual(statusFiles(), []);
  });
  it('a refusal prints no Rollback line: nothing was changed', () => {
    prepare({ tables: ['node'] });
    const r = data();
    assert.strictEqual(r.status, 1);
    assert.doesNotMatch(r.stderr, /Rollback/);
  });
  it('the typed host name replaces the data after a backup on the app, and says where the backup is', () => {
    prepare({ tables: ['node', 'users'] });
    fs.writeFileSync(path.join(sb.app, 'web', 'sites', 'default', 'files', 'app-only.txt'), 'x');
    const r = replace(APP_HOST);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(jobOf().mode, 'replace');
    assert.match(r.stdout, /Backup of the previous database on the app: \.logs\/backup-before-replace-\d{8}-\d{6}\.sql\.gz/);
    assert.match(r.stdout, /Backup of the previous files on the app: \.logs\/files-before-replace-\d{8}-\d{6}\.tgz/);
    const t = /backup-before-replace-(\d{8}-\d{6})/.exec(r.stdout)[1];
    assert.match(r.stdout, new RegExp(`To undo it, in the app's Code Server terminal: sh /var/www/html/\.devpanel/dp-restore\.sh ${t}$`, 'm'));
    assert.ok(!fs.existsSync(path.join(sb.app, 'web', 'sites', 'default', 'files', 'app-only.txt')), 'files only on the app are gone');
    const backups = fs.readdirSync(path.join(sb.app, '.logs')).filter((f) => f.startsWith('backup-before-replace-'));
    assert.strictEqual(backups.length, 1);
    assert.deepStrictEqual(statusFiles(), []);
  });
});
