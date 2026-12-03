'use strict';
// `ddev devpanel-push --setup`: records the DevPanel target of this branch in .ddev/devpanel-push.conf.
const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { IDS, sandbox, makeSite, listTable } = require('./helpers.js');

let sb;
const CONF = () => path.join(sb.site, '.ddev', 'devpanel-push.conf');
// Longer than the 42 characters the CLI shows in its URL column.
const LONG_HOST = 'prod-000000-111111-abcdefghijkl.devpanel.app';
beforeEach(() => {
  sb = sandbox();
  makeSite(sb);
  fs.writeFileSync(path.join(sb.root, 'list.txt'), listTable([
    { id: '0'.repeat(24), project: '1'.repeat(24), url: 'prod-other.devpanel.app' },
    { id: IDS.app, project: IDS.project, url: LONG_HOST },
  ]));
  sb.handler('devpanel', `
case "$1 $2" in
  "list applications") cat "${posix(sb.root)}/list.txt" ;;
  *) echo "devpanel stub: unexpected $*" >&2; exit 1 ;;
esac`);
});
afterEach(() => sb.cleanup());
function posix(p) { return p.replace(/\\/g, '/'); }
const setup = (typed, env = {}) => {
  fs.writeFileSync(sb.tty, typed.map((l) => `${l}\n`).join(''));
  return sb.run(path.join(sb.site, '.ddev', 'commands', 'host', 'devpanel-push'), ['--setup'], { env });
};
const conf = () => fs.readFileSync(CONF(), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));

it('takes the project ID from the app row and the URL from the user (the list cuts it)', () => {
  const r = setup([IDS.ws, IDS.app, `https://${LONG_HOST}/`]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(conf(), [`workspace=${IDS.ws}`, `project=${IDS.project}`, `app.main=${IDS.app}`, `url.main=https://${LONG_HOST}`]);
  const list = sb.calls_().find((c) => c.name === 'devpanel');
  assert.deepStrictEqual(list.args, ['list', 'applications', '-w', IDS.ws, '--status', 'all']);
  assert.match(r.stdout, /commit/);
});

it('keeps the entries of other branches and replaces this branch\'s', () => {
  fs.writeFileSync(CONF(), `workspace=${IDS.ws}\nproject=${IDS.project}\napp.feature/x=${'2'.repeat(24)}\nurl.feature/x=https://x.devpanel.app\napp.main=${'3'.repeat(24)}\nurl.main=https://old.devpanel.app\n`);
  const r = setup(['', IDS.app, `https://${LONG_HOST}`]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const c = conf();
  assert.ok(c.includes(`app.feature/x=${'2'.repeat(24)}`) && c.includes('url.feature/x=https://x.devpanel.app'));
  assert.deepStrictEqual(c.filter((l) => l.startsWith('app.main=')), [`app.main=${IDS.app}`]);
  assert.deepStrictEqual(c.filter((l) => l.startsWith('url.main=')), [`url.main=https://${LONG_HOST}`]);
});

it('refuses an app that is not in the workspace', () => {
  const r = setup([IDS.ws, 'abcdefabcdefabcdefabcdef', `https://${LONG_HOST}`]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /not in workspace/);
  assert.ok(!fs.existsSync(CONF()));
});

it('refuses a URL that is not https://<host>', () => {
  for (const bad of [`http://${LONG_HOST}`, `https://${LONG_HOST}/node/1`, 'prod.devpanel.app']) {
    const r = setup([IDS.ws, IDS.app, bad]);
    assert.strictEqual(r.status, 1, bad);
    assert.match(r.stderr, /not an app URL/);
  }
});

it('asks for the project ID when the CLI table no longer has the expected columns', () => {
  fs.writeFileSync(path.join(sb.root, 'list.txt'), `APP  PROJECT  URL\n${IDS.app} ${IDS.project} x\n`);
  const r = setup([IDS.ws, IDS.app, IDS.project, `https://${LONG_HOST}`]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(conf().includes(`project=${IDS.project}`));
});

it('says to log in when the CLI is not logged in', () => {
  sb.handler('devpanel', "echo 'Not logged in. Run `devpanel login` first.' >&2; exit 1");
  const r = setup([IDS.ws, IDS.app, `https://${LONG_HOST}`]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /devpanel login/);
});

it('needs a terminal', () => {
  const r = sb.run(path.join(sb.site, '.ddev', 'commands', 'host', 'devpanel-push'), ['--setup'],
    { env: { DP_TTY: posix(path.join(sb.root, 'no-such-tty')) } });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /terminal/);
});
