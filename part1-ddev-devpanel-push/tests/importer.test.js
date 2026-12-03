'use strict';
// .devpanel/dp-import.sh (+ dp-import.bash), run on the app by the console Command webhook as
// `sh /var/www/html/.devpanel/dp-import.sh`. Stubs stand in for mysql, mysqldump, sudo and drush.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { sandbox, makeApp, makeUpload, runImporter, statusOf, posix, shell, DB_ENV } = require('./helpers.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let sb;
beforeEach(() => { sb = sandbox(); makeApp(sb); });
afterEach(() => sb.cleanup());

const tables = (list) => fs.writeFileSync(path.join(sb.db, 'tables'), list.map((t) => `${t}\n`).join(''));
const sqlCalls = () => sb.calls_().filter((c) => c.name === 'mysql' && !c.args.includes('SHOW TABLES'));
const appFiles = () => fs.readdirSync(sb.app).filter((f) => f.startsWith('dp-'));
const logs = (prefix) => (fs.existsSync(path.join(sb.app, '.logs'))
  ? fs.readdirSync(path.join(sb.app, '.logs')).filter((f) => f.startsWith(prefix)).sort() : []);
function seedBackups(times, prefix = 'backup-before-replace-', ext = '.sql.gz') {
  fs.mkdirSync(path.join(sb.app, '.logs'), { recursive: true });
  for (const t of times) {
    const f = path.join(sb.app, '.logs', `${prefix}${t}${ext}`);
    fs.writeFileSync(f, zlib.gzipSync('CREATE TABLE x;'));
    const d = new Date(`2026-11-${t.slice(6, 8)}T00:00:00Z`);
    fs.utimesSync(f, d, d);
  }
}
/** The webhook log is public: every run must print nothing at all. */
function run(env) {
  const r = runImporter(sb, env);
  assert.strictEqual(r.stdout, '', 'stdout must stay empty: the webhook log is public');
  assert.strictEqual(r.stderr, '', 'stderr must stay empty: the webhook log is public');
  return r;
}

describe('load into an empty database', () => {
  it('imports, restores the files, reports ok and removes the uploads', () => {
    const id = makeUpload(sb, { files: { 'logo.png': 'png', 'docs/a.pdf': 'pdf' } });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'ok', JSON.stringify(st));
    assert.strictEqual(st.mode, 'load');
    assert.strictEqual(st.tables, '2');
    assert.strictEqual(st.files, '2');
    assert.strictEqual(st.backup, 'none');
    assert.strictEqual(st.importer, '1');
    assert.match(sqlCalls()[0].stdin, /CREATE TABLE `node`/);
    assert.strictEqual(fs.readFileSync(path.join(sb.app, 'web/sites/default/files/docs/a.pdf'), 'utf8'), 'pdf');
    assert.deepStrictEqual(appFiles(), [], 'uploads must be gone from the app root');
    assert.ok(!fs.existsSync(path.join(sb.app, '.logs', `dp-import-${id}`)), 'work folder must be gone');
    assert.ok(fs.readdirSync(path.join(sb.app, '.logs')).some((f) => /^dp-import-.*\.log$/.test(f)), 'private log');
    assert.ok(sb.calls_().some((c) => c.name === 'drush' && c.args.join(' ') === '-y cache:rebuild'));
  });

  it('refuses a database that already has tables: no DROP, no import, and exit 0 (a refusal on purpose is not a failure)', () => {
    tables(['node']);
    const id = makeUpload(sb);
    const r = run();
    assert.strictEqual(r.status, 0, 'the webhook run must not show as an error in the app\'s Activities');
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'refused');
    assert.match(st.message, /not empty.*--replace/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(appFiles(), [], 'uploads are removed on failure too');
  });

  it('refuses a dump whose checksum does not match: database untouched', () => {
    const id = makeUpload(sb, { badSha: true });
    const r = run();
    assert.notStrictEqual(r.status, 0, 'a real failure still exits non-zero');
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.strictEqual(st.step, 'checksums');
    assert.ok(!sb.calls_().some((c) => c.name === 'mysql'));
  });

  it('refuses a job format it does not know, and says to push the code first', () => {
    const id = makeUpload(sb, { version: '2' });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.match(st.message, /ddev devpanel-push/);
    assert.ok(!sb.calls_().some((c) => c.name === 'mysql'));
  });
});

describe('replace', () => {
  it('backs up the database before any DROP, then imports', () => {
    tables(['node', 'users']);
    const id = makeUpload(sb, { mode: 'replace' });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'ok', JSON.stringify(st));
    assert.match(st.backup, /^\.logs\/backup-before-replace-\d{8}-\d{6}\.sql\.gz$/);
    const backup = zlib.gunzipSync(fs.readFileSync(path.join(sb.app, st.backup))).toString();
    assert.match(backup, /CREATE TABLE `node`/);
    const calls = sb.calls_();
    const dump = calls.find((c) => c.name === 'mysqldump').n;
    const drop = calls.find((c) => c.name === 'mysql' && /DROP TABLE/.test(c.stdin)).n;
    const load = calls.find((c) => c.name === 'mysql' && /INSERT INTO `node`/.test(c.stdin)).n;
    assert.ok(dump < drop && drop < load, `order dump ${dump} < drop ${drop} < import ${load}`);
  });

  it('stops before any DROP when mysqldump fails', () => {
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'dump-fails'), '');
    const id = makeUpload(sb, { mode: 'replace' });
    const r = run();
    assert.notStrictEqual(r.status, 0, 'a failed backup still exits non-zero');
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.strictEqual(st.step, 'backup');
    assert.deepStrictEqual(sqlCalls(), []);
  });

  it('stops before any DROP when the backup holds no table, and leaves no backup file', () => {
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'dump-empty'), '');
    const id = makeUpload(sb, { mode: 'replace' });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.match(st.message, /no table/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(logs('backup-before-replace-'), [], 'an empty backup must not look like a restore point');
  });

  it('a dump that dies half-way leaves no backup and no .part; the good backups are all kept', () => {
    seedBackups(['20261101-000000', '20261102-000000', '20261103-000000']);
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'dump-truncated'), '');
    const id = makeUpload(sb, { mode: 'replace' });
    const r = run();
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(statusOf(sb, id).step, 'backup');
    assert.deepStrictEqual(sqlCalls(), [], 'no DROP, no import');
    assert.deepStrictEqual(logs('backup-before-replace-'), ['backup-before-replace-20261101-000000.sql.gz',
      'backup-before-replace-20261102-000000.sql.gz', 'backup-before-replace-20261103-000000.sql.gz'],
    'no truncated file under a final name, and the prune did not drop a good backup for it');
  });

  it('an error after the DROP keeps the backup name in the status: the way back', () => {
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'import-fails'), '');
    const id = makeUpload(sb, { mode: 'replace' });
    const r = run();
    assert.notStrictEqual(r.status, 0);
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.strictEqual(st.step, 'import-database');
    assert.match(st.backup || '', /^\.logs\/backup-before-replace-\d{8}-\d{6}\.sql\.gz$/, JSON.stringify(st));
    assert.ok(fs.existsSync(path.join(sb.app, st.backup)));
  });

  it('a .part left by a killed run is removed by the next run and never counts as a backup', () => {
    fs.mkdirSync(path.join(sb.app, '.logs'), { recursive: true });
    fs.writeFileSync(path.join(sb.app, '.logs', 'backup-before-replace-20261101-000000.sql.gz.part'), 'half');
    tables(['node']);
    makeUpload(sb, { mode: 'replace' });
    run();
    assert.deepStrictEqual(logs('backup-before-replace-').filter((f) => f.endsWith('.part')), []);
    assert.strictEqual(logs('backup-before-replace-').length, 1);
  });

  it('keeps the three newest backups', () => {
    fs.mkdirSync(path.join(sb.app, '.logs'), { recursive: true });
    for (const t of ['20261101-000000', '20261102-000000', '20261103-000000']) {
      fs.writeFileSync(path.join(sb.app, '.logs', `backup-before-replace-${t}.sql.gz`), zlib.gzipSync('CREATE TABLE x;'));
      const old = new Date(`2026-11-0${t[7]}T00:00:00Z`);
      fs.utimesSync(path.join(sb.app, '.logs', `backup-before-replace-${t}.sql.gz`), old, old);
    }
    tables(['node']);
    makeUpload(sb, { mode: 'replace' });
    run();
    const backups = fs.readdirSync(path.join(sb.app, '.logs')).filter((f) => f.startsWith('backup-before-replace-')).sort();
    assert.strictEqual(backups.length, 3, backups.join(', '));
    assert.ok(!backups.includes('backup-before-replace-20261101-000000.sql.gz'), 'the oldest goes');
  });
});

describe('files on the app', () => {
  const filesDir = () => path.join(sb.app, 'web', 'sites', 'default', 'files');
  const seedAppFiles = (files) => {
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(filesDir(), name), content);
  };
  const listArchive = (rel) => {
    const r = sb.bash(`tar -tzf "${rel}"`, { cwd: sb.app });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout.split('\n').map((l) => l.replace(/^\.\//, '')).filter(Boolean).sort();
  };

  it('replace backs up the files first, then swaps in a clean folder: files only on the app do not stay behind', () => {
    seedAppFiles({ 'app-only.txt': 'only on the app', 'logo.png': 'old logo' });
    tables(['node']);
    const id = makeUpload(sb, { mode: 'replace', files: { 'logo.png': 'new logo' } });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'ok', JSON.stringify(st));
    assert.deepStrictEqual(fs.readdirSync(filesDir()).sort(), ['logo.png'], 'only what the archive holds');
    assert.strictEqual(fs.readFileSync(path.join(filesDir(), 'logo.png'), 'utf8'), 'new logo');
    assert.match(st.files_backup, /^\.logs\/files-before-replace-\d{8}-\d{6}\.tgz$/);
    assert.deepStrictEqual(listArchive(st.files_backup), ['app-only.txt', 'logo.png']);
    assert.strictEqual(st.files_backup.slice(-19, -4), st.backup.slice(-22, -7), 'one time stamp for both backups');
    assert.deepStrictEqual(logs('files-before-replace-').filter((f) => f.endsWith('.part')), []);
  });

  it('keeps the three newest files backups', () => {
    seedBackups(['20261101-000000', '20261102-000000', '20261103-000000'], 'files-before-replace-', '.tgz');
    seedAppFiles({ 'a.txt': 'a' });
    tables(['node']);
    makeUpload(sb, { mode: 'replace' });
    run();
    const kept = logs('files-before-replace-');
    assert.strictEqual(kept.length, 3, kept.join(', '));
    assert.ok(!kept.includes('files-before-replace-20261101-000000.tgz'), 'the oldest goes');
  });

  it('a failed files backup changes nothing: no DROP, no import, the files untouched, no backup left', () => {
    seedAppFiles({ 'app-only.txt': 'only on the app' });
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'files-backup-fails'), '');
    const id = makeUpload(sb, { mode: 'replace', files: { 'logo.png': 'new' } });
    const r = run();
    assert.notStrictEqual(r.status, 0);
    const st = statusOf(sb, id);
    assert.strictEqual(st.step, 'backup-files');
    assert.match(st.message, /nothing was changed/);
    assert.deepStrictEqual(sqlCalls(), [], 'no DROP, no import');
    assert.deepStrictEqual(fs.readdirSync(filesDir()), ['app-only.txt']);
    assert.deepStrictEqual(logs('files-before-replace-'), []);
  });

  it('an error after the swap keeps both backup names in the status', () => {
    seedAppFiles({ 'a.txt': 'a' });
    tables(['node']);
    fs.writeFileSync(path.join(sb.db, 'import-fails'), '');
    const id = makeUpload(sb, { mode: 'replace' });
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'error');
    assert.match(st.backup, /backup-before-replace-/);
    assert.match(st.files_backup, /files-before-replace-/);
  });
});

describe('ownership and sudo (the 15-minute hang of the earlier attempt)', () => {
  it('chowns only the files folder; the status folder is outside it and still gets the final status', () => {
    const id = makeUpload(sb);
    run();
    const chowns = sb.calls_().filter((c) => c.name === 'sudo' && c.args[1] === 'chown');
    assert.strictEqual(chowns.length, 1);
    const target = chowns[0].args[chowns[0].args.length - 1].toLowerCase();
    assert.match(target, /\/web\/sites\/default\/files$/);
    const statusDir = posix(path.join(sb.app, 'web', 'dp-import-status')).toLowerCase();
    assert.ok(!statusDir.endsWith(target.replace(/^.*\/app\//, '/app/')) && !statusDir.includes('/sites/default/files'),
      `status folder ${statusDir} must not be inside the chown target ${target}`);
    assert.strictEqual(statusOf(sb, id).state, 'ok', 'the final status was written after the chown');
  });

  it('without passwordless sudo it probes once (sudo -n true), works without it, and warns about the chown', () => {
    fs.writeFileSync(path.join(sb.db, 'sudo-denied'), '');
    const id = makeUpload(sb);
    run();
    const st = statusOf(sb, id);
    assert.strictEqual(st.state, 'ok', JSON.stringify(st));
    assert.match(st.warning || '', /chown/);
    assert.deepStrictEqual(sb.calls_().filter((c) => c.name === 'sudo').map((c) => c.args.join(' ')), ['-n true']);
    assert.ok(fs.existsSync(path.join(sb.app, 'web/sites/default/files/logo.png')));
  });

  it('calls sudo only with -n (a password prompt would hang the webhook)', () => {
    makeUpload(sb);
    run();
    const sudo = sb.calls_().filter((c) => c.name === 'sudo');
    assert.ok(sudo.length >= 2);
    for (const c of sudo) assert.strictEqual(c.args[0], '-n', c.args.join(' '));
  });
});

describe('public status files', () => {
  const statusDir = () => path.join(sb.app, 'web', 'dp-import-status');
  const ago = (file, minutes) => { const t = new Date(Date.now() - minutes * 60000); fs.utimesSync(file, t, t); };

  it('a run without a job is the cleanup call: it deletes every status file', () => {
    makeUpload(sb);
    run();
    assert.strictEqual(fs.readdirSync(statusDir()).length, 1);
    run();
    assert.deepStrictEqual(fs.readdirSync(statusDir()), []);
  });

  it('every run deletes status files and stray uploads older than one hour, and keeps newer ones', () => {
    fs.mkdirSync(statusDir(), { recursive: true });
    const old = path.join(statusDir(), `${'a'.repeat(32)}.txt`);
    const fresh = path.join(statusDir(), `${'b'.repeat(32)}.txt`);
    fs.writeFileSync(old, 'state=ok\n'); ago(old, 61);
    fs.writeFileSync(fresh, 'state=ok\n'); ago(fresh, 30);
    const strayOld = path.join(sb.app, `dp-${'c'.repeat(32)}-db.sql.gz`);
    const strayFresh = path.join(sb.app, `dp-${'d'.repeat(32)}-files.tgz`);
    fs.writeFileSync(strayOld, 'x'); ago(strayOld, 61);
    fs.writeFileSync(strayFresh, 'x'); ago(strayFresh, 5);
    const id = makeUpload(sb);
    run();
    assert.ok(!fs.existsSync(old), 'a status file older than one hour is deleted');
    assert.ok(fs.existsSync(fresh), 'a newer status file stays until its cleanup call');
    assert.ok(!fs.existsSync(strayOld), 'a stray upload older than one hour is deleted');
    assert.ok(fs.existsSync(strayFresh), 'a newer stray upload may still get its job');
    assert.strictEqual(statusOf(sb, id).state, 'ok');
  });

  it('holds only state, step, version, mode, time and counts: nothing from the database', () => {
    const id = makeUpload(sb);
    run();
    const keys = Object.keys(statusOf(sb, id)).sort();
    assert.deepStrictEqual(keys, ['backup', 'beat', 'files', 'files_backup', 'importer', 'mode', 'state', 'step', 'tables']);
  });
});

describe('robustness', () => {
  it('status writes from the heartbeat and from the steps never collide (heartbeat every 50 ms)', () => {
    for (let i = 0; i < 3; i++) {
      tables(['node']);
      const id = makeUpload(sb, { mode: 'replace' });
      run({ DP_IMPORT_BEAT: '0.05' });
      assert.strictEqual(statusOf(sb, id).state, 'ok', `round ${i}: ${JSON.stringify(statusOf(sb, id))}`);
    }
  });

  // A long import: the database step waits for a release flag, so the run holds the lock as long as a test needs.
  const lockPath = () => path.join(sb.app, '.logs', 'dp-import.lock');
  const hoursAgo = (file, h) => { const t = new Date(Date.now() - h * 3600 * 1000); fs.utimesSync(file, t, t); };
  function startSlowImport() {
    sb.handler('mysql', `
case " $* " in *"SHOW TABLES"*) cat "$FAKE_DB/tables" 2>/dev/null; exit 0 ;; esac
cat > /dev/null
for i in $(seq 300); do [ -f "$FAKE_DB/release" ] && break; sleep 0.1; done
printf 'node\\nusers\\n' > "$FAKE_DB/tables"`);
    const id = makeUpload(sb);
    const child = spawn(shell().sh, [posix(path.join(sb.app, '.devpanel', 'dp-import.sh'))],
      { cwd: sb.app, env: { ...sb.env, ...DB_ENV, DP_IMPORT_BEAT: '0.2' } });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    const release = () => { fs.writeFileSync(path.join(sb.db, 'release'), ''); return Promise.race([exited, sleep(15000)]); };
    return { id, exited, release };
  }
  async function untilStep(id, step) {
    for (let i = 0; i < 200 && statusOf(sb, id)?.step !== step; i++) await sleep(100);
    assert.strictEqual(statusOf(sb, id)?.step, step);
  }

  it('the heartbeat keeps the lock fresh: a run that starts hours into a long import still finds it', async () => {
    const first = startSlowImport();
    try {
      await untilStep(first.id, 'import-database');
      // As if this import had started three hours ago: older than the two hours after which a lock counts as left behind.
      hoursAgo(lockPath(), 3);
      await sleep(1500);
      assert.ok(Date.now() - fs.statSync(lockPath()).mtimeMs < 60000, 'the heartbeat touched the lock');
      const second = makeUpload(sb);
      run();
      assert.strictEqual(statusOf(sb, second), null, 'the second run found a live lock and changed nothing');
    } finally {
      assert.strictEqual(await first.release(), 0);
    }
    assert.strictEqual(statusOf(sb, first.id).state, 'ok');
  });

  it('a heartbeat whose importer was killed (kill -9, OOM) stops: it never keeps the lock or the status alive', async () => {
    const first = startSlowImport();
    try {
      await untilStep(first.id, 'import-database');
      const log = logs('dp-import-').map((f) => /^dp-import-\d{8}-\d{6}-(\d+)\.log$/.exec(f)).find(Boolean);
      assert.ok(log, 'the importer log names its pid');
      const k = sb.bash(`kill -9 ${log[1]}`);   // the importer only: its heartbeat subshell is left behind
      assert.strictEqual(k.status, 0, k.stderr);
      await sleep(800);                         // a few beats: an orphaned heartbeat would have written by now
      hoursAgo(lockPath(), 3);
      const status = path.join(sb.app, 'web', 'dp-import-status', `${first.id}.txt`);
      const before = fs.readFileSync(status, 'utf8');
      await sleep(1500);
      assert.ok(Date.now() - fs.statSync(lockPath()).mtimeMs > 3600 * 1000, 'the lock went stale: the next run can take it');
      assert.strictEqual(fs.readFileSync(status, 'utf8'), before, 'the beat went stale: the add-on reports a stall');
    } finally {
      await first.release();
      await sleep(1000);   // the killed run's database pipeline sees the release and ends before the sandbox goes
    }
  });

  it('ok, refused and error are final: nothing writes the status again after the importer exits (heartbeat every 50 ms)', async () => {
    const cases = [
      { state: 'ok', setup: () => {} },
      { state: 'refused', setup: () => tables(['node']) },
      { state: 'error', setup: () => fs.writeFileSync(path.join(sb.db, 'import-fails'), '') },
    ];
    for (const c of cases) {
      fs.rmSync(path.join(sb.db, 'tables'), { force: true });
      fs.rmSync(path.join(sb.db, 'import-fails'), { force: true });
      c.setup();
      const id = makeUpload(sb);
      run({ DP_IMPORT_BEAT: '0.05' });
      const f = path.join(sb.app, 'web', 'dp-import-status', `${id}.txt`);
      const before = fs.readFileSync(f, 'utf8');
      await sleep(500);
      assert.strictEqual(statusOf(sb, id).state, c.state);
      assert.strictEqual(fs.readFileSync(f, 'utf8'), before, `${c.state}: the status changed after the importer exited`);
    }
  });

  it('a second run while one holds the lock changes nothing', () => {
    fs.mkdirSync(path.join(sb.app, '.logs', 'dp-import.lock'), { recursive: true });
    const id = makeUpload(sb);
    run();
    assert.strictEqual(statusOf(sb, id), null);
    assert.strictEqual(appFiles().length, 3, 'the uploads wait for the running import to finish');
  });

  it('the webhook entry is a short POSIX script that sends all output away (dash runs it)', () => {
    const text = fs.readFileSync(path.join(sb.app, '.devpanel', 'dp-import.sh'), 'utf8');
    const code = text.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    assert.deepStrictEqual(code, ['exec bash "$(dirname "$0")/dp-import.bash" </dev/null >/dev/null 2>&1']);
  });
});
