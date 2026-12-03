'use strict';
// tools/lib/policy.js: script classification (G5, INVARIANTS I3) and the path helpers every hook uses.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const P = require('../lib/policy.js');

// Scripts shipped by the parts: .ps1, .sh, or extensionless with a #! line.
function partScripts() {
  const out = [];
  for (const top of fs.readdirSync(REPO).filter((d) => /^part\d/.test(d))) {
    (function rec(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) rec(f);
        else if (/\.(ps1|sh)$/i.test(e.name) || (!path.extname(e.name) && fs.readFileSync(f, 'utf8').startsWith('#!'))) {
          out.push(path.relative(REPO, f).replace(/\\/g, '/'));
        }
      }
    })(path.join(REPO, top));
  }
  return out;
}
const callsCluster = (rel) => /\b(kubectl|helm)\b/.test(fs.readFileSync(path.join(REPO, rel), 'utf8'));

test('every part script that calls kubectl or helm is classified in policy.js', () => {
  const scripts = partScripts().filter(callsCluster);
  assert.ok(scripts.length >= 3, `expected the Part 2/3 scripts, found ${scripts.join(', ')}`);
  assert.deepStrictEqual(P.unclassifiedScripts(scripts), [],
    'add them to CLUSTER_SCRIPTS or READONLY_SCRIPTS in tools/lib/policy.js');
});

test('classification check flags a new unclassified script (fixture)', () => {
  assert.deepStrictEqual(P.unclassifiedScripts(['part9-new/deploy.ps1']), ['part9-new/deploy.ps1']);
});

test('every classified script exists', () => {
  for (const rel of [...Object.keys(P.CLUSTER_SCRIPTS), ...Object.keys(P.READONLY_SCRIPTS)]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `${rel} is classified in policy.js but missing`);
  }
});

test('read-only scripts contain no cluster-changing verb', () => {
  for (const rel of Object.keys(P.READONLY_SCRIPTS)) {
    const hit = P.mutatingWordIn(fs.readFileSync(path.join(REPO, rel), 'utf8'));
    assert.strictEqual(hit, null, `${rel} is marked read-only but contains "${hit}"`);
  }
});

test('read-only check flags a cluster-changing verb, even through a wrapper function (fixture)', () => {
  assert.strictEqual(P.mutatingWordIn('function K { kubectl @args }\nK delete pod x'), 'delete');
  assert.strictEqual(P.mutatingWordIn('kubectl get pods -o wide'), null);
});

test('isGuardrailPath: Windows separators, case, Git Bash drive paths, user settings', () => {
  const win = process.platform === 'win32';
  assert.ok(P.isGuardrailPath(path.join(REPO, '.claude', 'hooks', 'guard.js')));
  assert.ok(P.isGuardrailPath('tools\\check.ps1', REPO));
  assert.ok(P.isGuardrailPath('INVARIANTS.md', REPO));
  assert.ok(P.isGuardrailPath('.githooks', REPO));
  assert.ok(P.isGuardrailPath(path.join(os.homedir(), '.claude', 'settings.json')));
  if (win) {
    assert.ok(P.isGuardrailPath(REPO.toUpperCase() + '\\CLAUDE.MD'));
    const gitBash = '/' + REPO[0].toLowerCase() + REPO.slice(2).replace(/\\/g, '/') + '/.githooks/pre-commit';
    assert.ok(P.isGuardrailPath(gitBash), gitBash);
  }
  assert.ok(!P.isGuardrailPath(path.join(REPO, 'part1-ddev-devpanel-push', 'README.md')));
  assert.ok(!P.isGuardrailPath(path.join(os.homedir(), '.claude', 'projects', 'x', 'memory', 'a.md')));
  assert.ok(!P.isGuardrailPath(path.join(REPO, 'toolsx', 'a.js')));
});

test('isDumpOrCredentialPath and isCredentialFile', () => {
  for (const p of ['db.sql', 'x/db.sql.tgz', 'files.tgz', 'a.tar.gz', 'b.dump', '.devpanel/dumps/x', '.devpanel/dumps',
    'C:\\site\\.devpanel\\dumps\\db.sql.tgz', 'prod.env', '.env', 'kubeconfig-prod']) {
    assert.ok(P.isDumpOrCredentialPath(p), p);
  }
  for (const p of ['README.md', 'part1-ddev-devpanel-push/devpanel-push/drupal/config.yml', 'environment.md']) {
    assert.ok(!P.isDumpOrCredentialPath(p), p);
  }
  assert.ok(P.isCredentialFile('~/.kube/config'));
  assert.ok(P.isCredentialFile('$HOME\\.kube\\config'));
  assert.ok(P.isCredentialFile('~/.devpanel/cmd-token.txt'));
  assert.ok(P.isCredentialFile('~/.devpanel/credentials.json'));
  assert.ok(P.isDumpOrCredentialPath('.devpanel/cmd-token.txt'), 'a token file in a site repo never gets committed');
  assert.ok(!P.isCredentialFile('.devpanel/re-config.sh'));
  assert.ok(!P.isCredentialFile('.kube/config.md'));
});
