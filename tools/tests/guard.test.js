'use strict';
// .claude/hooks/guard.js through its real interface: PreToolUse JSON on stdin, then exit code + output.
// Every rule G0-G13 has cases that must be stopped and cases that must pass (no over-blocking).
const { describe, it } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const FAKE = require('./fakes.js');

const REPO = path.resolve(__dirname, '..', '..');
const GUARD = path.join(REPO, '.claude', 'hooks', 'guard.js');
const NS = 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa';
const PROD = `--context prod@ovh-mks -n ${NS}`;

function run(stdin) {
  const r = spawnSync(process.execPath, [GUARD], { input: stdin, encoding: 'utf8', cwd: REPO });
  let decision = 'error';
  if (r.status === 2) decision = 'deny';
  else if (r.status === 0 && !r.stdout.trim()) decision = 'pass';
  else if (r.status === 0) {
    const out = JSON.parse(r.stdout).hookSpecificOutput || {};
    if (out.hookEventName === 'PreToolUse' && out.permissionDecision === 'ask') decision = 'ask';
  }
  return { decision, message: `${r.stderr}${r.stdout}`, status: r.status };
}
const payload = (tool_name, tool_input) => JSON.stringify({
  hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: REPO, permission_mode: 'default',
});

function expect(expected, rule, tool, input) {
  const label = input.command || `${input.file_path}`;
  it(`${expected.padEnd(4)} ${tool}: ${label.slice(0, 110)}`, () => {
    const r = run(payload(tool, input));
    assert.strictEqual(r.decision, expected, `exit ${r.status}: ${r.message}`);
    if (rule) assert.match(r.message, new RegExp(`\\b${rule}\\b`), r.message);
  });
}
const bash = (expected, rule, command) => expect(expected, rule, 'Bash', { command });
const ps = (expected, rule, command) => expect(expected, rule, 'PowerShell', { command });
const write = (expected, rule, file_path, content = 'x') => expect(expected, rule, 'Write', { file_path, content });
const edit = (expected, rule, file_path, new_string = 'y') =>
  expect(expected, rule, 'Edit', { file_path, old_string: 'x', new_string, replace_all: false });

describe('G0 a guard error goes to the user, never fails open', () => {
  it('ask  on stdin that is not JSON', () => {
    const r = run('this is not json');
    assert.strictEqual(r.decision, 'ask', r.message);
    assert.match(r.message, /G0/);
  });
  it('reads stdin that starts with a UTF-8 BOM (Windows PowerShell 5.1 pipes add one)', () => {
    assert.strictEqual(run(`﻿${payload('Bash', { command: 'git status' })}`).decision, 'pass');
    const r = run(`﻿${payload('Bash', { command: 'kubectl apply -f x.yaml' })}`);
    assert.strictEqual(r.decision, 'deny', r.message);
    assert.match(r.message, /G3/);
  });
});

describe('G1 devpanel exec is not available (F1)', () => {
  bash('deny', 'G1', 'devpanel exec my-app -- drush cr');
  ps('deny', 'G1', 'npx devpanel exec my-app');
  bash('pass', null, 'devpanel login');
});

describe('G2 only the two contexts and their namespaces', () => {
  bash('deny', 'G2', 'kubectl --context prod@ovh-mks -n default get pods');
  bash('deny', 'G2', 'kubectl get pods -A');
  bash('deny', 'G2', 'kubectl -n kube-system get pods');
  ps('deny', 'G2', 'kubectl --context=other@cluster get pods');
  ps('deny', 'G2', `kubectl --context kong@ovh-mks --namespace=${NS} get pods`);
  bash('deny', 'G2', 'helm list --all-namespaces');
  bash('deny', 'G2', 'kubectl config set-context --current --namespace=default');
  bash('pass', null, `kubectl ${PROD} get pods`);
  ps('pass', null, 'kubectl --context kong@ovh-mks get svc');
  bash('pass', null, 'helm template hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 -n default');
});

describe('G3 cluster changes name their context', () => {
  bash('deny', 'G3', 'kubectl apply -f x.yaml');
  ps('deny', 'G3', `helm upgrade hindsight oci://x -n ${NS} -f values-ovh.yaml`);
  bash('deny', 'G3', `kubectl -n ${NS} delete pod x`);
});

describe('G4 cluster changes need the user\'s OK', () => {
  bash('ask', 'G4', `kubectl ${PROD} delete pod harness-probe-x`);
  ps('ask', 'G4', '& kubectl --context=prod@ovh-mks apply -f x.yaml');
  bash('ask', 'G4', 'kubectl --context prod@ovh-mks rollout restart deployment/x');
  bash('ask', 'G4', 'kubectl --context prod@ovh-mks apply --dry-run=client -f x.yaml');
  bash('ask', 'G4', `bash -c "kubectl ${PROD} delete pod x"`);
  ps('ask', 'G4', `powershell -NoProfile -Command "kubectl ${PROD} scale deployment x --replicas=0"`);
  ps('ask', 'G4', 'Get-ChildItem *.yaml | ForEach-Object { kubectl --context prod@ovh-mks apply -f $_ }');
  bash('ask', 'G4', 'echo $(kubectl --context prod@ovh-mks delete pod x)');
  ps('ask', 'G4', `"C:\\Program Files\\kubectl\\kubectl.exe" ${PROD} patch deployment x -p '{"spec":{}}'`);
  bash('ask', 'G4', `helm --kube-context prod@ovh-mks -n ${NS} uninstall harness-probe-x`);
  bash('ask', 'G4', 'helm upgrade hindsight oci://x --kube-context=prod@ovh-mks -f values-ovh.yaml');
  bash('pass', null, 'kubectl --context prod@ovh-mks rollout status deployment/x');
  bash('pass', null, `kubectl ${PROD} get pods -o wide`);
  bash('pass', null, 'git commit -m "document kubectl delete in the README"');
});

describe('G5 part scripts that change the cluster', () => {
  ps('ask', 'G5', '.\\part3-hindsight-ovh\\test-hindsight.ps1');
  ps('ask', 'G5', 'powershell -NoProfile -ExecutionPolicy Bypass -File part2-kong-error-page/test-error-page.ps1');
  ps('ask', 'G5', '& ./part3-hindsight-ovh/create-secrets.ps1 -Context prod@ovh-mks');
  ps('pass', null, 'Get-Content part3-hindsight-ovh/test-hindsight.ps1');
  ps('pass', null, 'powershell -NoProfile -ExecutionPolicy Bypass -File tools/check.ps1');
});

describe('G6 secret values never reach the transcript', () => {
  bash('deny', 'G6', 'kubectl --context prod@ovh-mks get secret hindsight-secrets -o yaml');
  ps('deny', 'G6', "kubectl get secrets/hindsight-secrets -ojsonpath='{.data.postgres-password}'");
  bash('deny', 'G6', 'kubectl config view --raw');
  bash('deny', 'G6', 'cat ~/.kube/config');
  ps('deny', 'G6', 'Get-Content $HOME\\.kube\\config');
  ps('deny', 'G6', 'Get-Content .env');
  bash('deny', 'G6', 'echo "$DP_ACCESS_TOKEN"');
  ps('deny', 'G6', 'Write-Output $env:ANTHROPIC_API_KEY');
  ps('deny', 'G6', '$env:ANTHROPIC_API_KEY');
  bash('deny', 'G6', 'printenv');
  bash('deny', 'G6', 'env | grep -i token');
  ps('deny', 'G6', 'Get-ChildItem env:');
  ps('deny', 'G6', "[Environment]::GetEnvironmentVariable('DP_ACCESS_TOKEN','User')");
  bash('deny', 'G6', 'cat ~/.devpanel/cmd-token.txt');
  ps('deny', 'G6', 'Get-Content $HOME\\.devpanel\\credentials.json');
  bash('pass', null, 'kubectl --context prod@ovh-mks get secrets');
  bash('pass', null, 'kubectl config view');
  bash('pass', null, 'echo "$DP_ACCESS_TOKEN" | some-cli login --token-stdin');
  bash('pass', null, 'echo $HOME');
  ps('pass', null, "$env:Path=[Environment]::GetEnvironmentVariable('Path','Machine')");
});

describe('G7 dumps never get staged', () => {
  bash('deny', 'G7', 'git add .devpanel/dumps/db.sql.tgz');
  ps('deny', 'G7', 'git add backup.sql README.md');
  bash('ask', 'G7', 'git add -f notes.txt');
  bash('pass', null, 'git add README.md tools/lib/policy.js');
});

describe('G8 git hooks are never skipped', () => {
  bash('deny', 'G8', 'git commit --no-verify -m probe');
  ps('deny', 'G8', 'git commit -nm probe');
  bash('deny', 'G8', 'git -c core.hooksPath=/dev/null commit -m probe');
  bash('ask', 'G8', 'git config core.hooksPath .githooks');
  ps('ask', 'G8', 'git config --unset core.hooksPath');
  bash('pass', null, 'git config --get core.hooksPath');
  bash('pass', null, 'git commit -m "-n is a flag"');
  bash('pass', null, 'git commit -am "fix the import"');
});

describe('G9 force pushes need the user\'s OK', () => {
  bash('ask', 'G9', 'git push --force origin main');
  bash('ask', 'G9', 'git push --force-with-lease');
  ps('ask', 'G9', 'git push -fu origin harness-baseline');
  bash('ask', 'G9', 'git push origin +main');
  bash('ask', 'G9', 'git -C . push -f');
  bash('ask', 'G9', 'git push --mirror');
  bash('pass', null, 'git push origin main');
  bash('pass', null, 'git push --follow-tags -u origin main');
});

describe('G10 shell commands that write guardrail files, or wipe uncommitted work', () => {
  ps('ask', 'G10', "Set-Content .claude/settings.json '{}'");
  bash('ask', 'G10', 'echo x > .githooks/pre-commit');
  ps('ask', 'G10', 'Add-Content -Path .claude\\settings.json -Value ""');
  bash('ask', 'G10', "sed -i 's/a/b/' tools/check.ps1");
  ps('ask', 'G10', 'Remove-Item tools\\tests -Recurse -Force');
  bash('ask', 'G10', 'git checkout -- INVARIANTS.md');
  bash('ask', 'G10', 'git reset --hard');
  bash('ask', 'G10', 'git stash');
  bash('ask', 'G10', 'git clean -fd');
  bash('ask', 'G10', 'git restore .');
  bash('ask', 'G10', `node -e "require('fs').writeFileSync('.claude/hooks/guard.js','')"`);
  bash('pass', null, 'cat .claude/settings.json');
  bash('pass', null, 'node --test "tools/tests/*.test.js" > out.txt');
  bash('pass', null, 'git stash list');
  bash('pass', null, 'git restore --staged README.md');
  ps('pass', null, 'Copy-Item README.md D:\\backup\\README.md');
});

describe('G11 devpanel upload needs the user\'s OK', () => {
  bash('ask', 'G11', 'devpanel upload --app main db.sql.gz');
  bash('ask', 'G11', 'ddev devpanel-push --data');
  ps('ask', 'G11', 'ddev devpanel-push --replace');
  bash('ask', 'G11', 'curl -sS -K - -X POST --data \'{"command":"sh /var/www/html/x.sh"}\' https://console.devpanel.com/webhooks/applications/abc/command');
  bash('pass', null, 'ddev devpanel-push');
  bash('pass', null, 'ddev devpanel-push --setup');
  bash('pass', null, 'curl -sS https://prod-x.devpanel.app/dp-import-status/x.txt');
});

describe('G12 no secrets written into files', () => {
  for (const [id, value] of Object.entries(FAKE)) {
    write('deny', 'G12', path.join(REPO, 'notes', `${id}.md`), `line one\n${value}\n`);
  }
  edit('deny', 'G12', path.join(REPO, 'part3-hindsight-ovh', 'README.md'), FAKE['secret-assignment']);
  write('pass', null, path.join(REPO, 'notes', 'ok.md'), 'DB_PASSWORD=$DB_PASSWORD\nexistingSecret: hindsight-secrets\n');
});

describe('G13 edits to guardrail files need the user\'s OK', () => {
  edit('ask', 'G13', `${REPO}\\.claude\\hooks\\guard.js`);
  write('ask', 'G13', path.join(REPO, 'INVARIANTS.md'));
  write('ask', 'G13', path.join(REPO, 'tools', 'tests', 'fixtures', 'x.sh'));
  write('ask', 'G13', path.join(os.homedir(), '.claude', 'settings.json'));
  write('pass', null, path.join(REPO, 'part1-ddev-devpanel-push', 'README.md'));
  write('pass', null, path.join(os.homedir(), '.claude', 'projects', 'x', 'memory', 'a.md'));
});
