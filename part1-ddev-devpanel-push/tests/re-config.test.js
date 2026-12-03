'use strict';
// .devpanel/re-config.sh runs on every deploy (init.sh) and push (Webhook CD): code only, never data from git.
const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { sandbox, makeApp, posix, DB_ENV, KIT } = require('./helpers.js');

let sb;
beforeEach(() => { sb = sandbox(); makeApp(sb); });
afterEach(() => sb.cleanup());

it('imports nothing even when an old repo still brings .devpanel/dumps to the app', () => {
  const dumps = path.join(sb.app, '.devpanel', 'dumps');
  fs.mkdirSync(dumps, { recursive: true });
  for (const f of ['db.sql.tgz', 'files.tgz', 'replace-token']) fs.writeFileSync(path.join(dumps, f), 'old');
  fs.writeFileSync(path.join(sb.app, '.devpanel', 'salt.txt'), 'salt\n');
  const r = sb.run(path.join(sb.app, '.devpanel', 're-config.sh'), [], { cwd: sb.app, env: { APP_ROOT: posix(sb.app), ...DB_ENV } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const calls = sb.calls_();
  assert.ok(calls.some((c) => c.name === 'composer' && c.args.includes('install')), 'composer install runs');
  assert.ok(calls.some((c) => c.name === 'drush' && c.args.includes('cache:rebuild')), 'cache rebuild runs');
  assert.deepStrictEqual(calls.filter((c) => ['mysql', 'mysqldump'].includes(c.name)), [], 'no database access');
  for (const c of calls.filter((x) => x.name === 'sudo')) assert.strictEqual(c.args[0], '-n', c.args.join(' '));
  assert.deepStrictEqual(fs.readdirSync(path.join(sb.app, 'web', 'sites', 'default', 'files')), [], 'no files restored');
  assert.ok(!fs.existsSync(path.join(sb.app, '.logs', '.imported-token')));
});

it('probes sudo -n true once and goes on without sudo when it needs a password', () => {
  fs.writeFileSync(path.join(sb.db, 'sudo-denied'), '');
  fs.writeFileSync(path.join(sb.app, '.devpanel', 'salt.txt'), 'salt\n');
  const r = sb.run(path.join(sb.app, '.devpanel', 're-config.sh'), [], { cwd: sb.app, env: { APP_ROOT: posix(sb.app), ...DB_ENV } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(sb.calls_().filter((c) => c.name === 'sudo').map((c) => c.args.join(' ')), ['-n true']);
});

it('has no import logic left', () => {
  const text = fs.readFileSync(path.join(KIT, 're-config.sh'), 'utf8');
  assert.doesNotMatch(text, /mysql|\.devpanel\/dumps|replace-token|tar /);
});
