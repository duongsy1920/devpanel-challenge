'use strict';
// .claude/settings.json and the /verify skill are wired as INVARIANTS.md says. Claude Code matches the
// permission rules itself, so their behaviour is proven by the live probes; this test fails when a rule
// or a hook is removed, or a hook points at a missing file.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const SETTINGS = path.join(REPO, '.claude', 'settings.json');
const SKILL = path.join(REPO, '.claude', 'skills', 'verify', 'SKILL.md');

const twins = (rules) => rules.flatMap((r) => [`Bash(${r})`, `PowerShell(${r})`]);
const REQUIRED = {
  deny: [
    'Read(~/.kube/**)', 'Read(**/kubeconfig*)', 'Read(**/.env)', 'Read(**/*.env)', 'Read(~/.devpanel/**)',
    ...twins(['kubectl config view --raw*', 'kubectl get secret* -o *', 'kubectl * get secret* -o *',
      'git add *.sql*', 'git add *.tgz*', 'git add *.devpanel/dumps*', 'git commit *--no-verify*', 'devpanel exec*']),
  ],
  ask: [
    ...twins(['apply', 'create', 'delete', 'patch', 'scale'].flatMap((v) => [`kubectl ${v} *`, `kubectl * ${v} *`])),
    ...twins(['install', 'upgrade', 'rollback', 'uninstall'].flatMap((v) => [`helm ${v} *`, `helm * ${v} *`])),
    ...twins(['git push --force*', 'git push -f*', 'git push * --force*', 'git push * -f*', 'git add -f *',
      'git add --force *', 'devpanel upload*', 'ddev devpanel-push --data*', 'ddev devpanel-push --replace*',
      'curl *console.devpanel.com/webhooks*']),
    'Edit(/.claude/**)', 'Edit(/.githooks/**)', 'Edit(/tools/**)', 'Edit(/INVARIANTS.md)', 'Edit(/CLAUDE.md)',
    'Edit(~/.claude/settings*.json)',
  ],
};
const HOOKS = [
  { event: 'PreToolUse', matcher: 'Bash|PowerShell|Edit|Write', script: '.claude/hooks/guard.js', onFailure: 'block' },
  { event: 'PostToolUse', matcher: 'Edit|Write', script: '.claude/hooks/post-edit.js' },
];

function settingsProblems(s) {
  const problems = [];
  const perms = s.permissions || {};
  for (const kind of ['deny', 'ask']) {
    for (const rule of REQUIRED[kind]) if (!(perms[kind] || []).includes(rule)) problems.push(`permissions.${kind} lacks ${rule}`);
  }
  if (perms.disableBypassPermissionsMode !== 'disable') problems.push('permissions.disableBypassPermissionsMode is not "disable"');
  for (const h of HOOKS) {
    const handlers = ((s.hooks || {})[h.event] || []).filter((e) => e.matcher === h.matcher).flatMap((e) => e.hooks || []);
    const handler = handlers.find((x) => x.type === 'command' && x.command === 'node'
      && (x.args || [])[0] === `\${CLAUDE_PROJECT_DIR}/${h.script}`);
    if (!handler) { problems.push(`${h.event} "${h.matcher}" does not run node ${h.script}`); continue; }
    if (!fs.existsSync(path.join(REPO, h.script))) problems.push(`${h.script} does not exist`);
    if (h.onFailure && handler.onFailure !== h.onFailure) problems.push(`${h.event} hook onFailure is not "${h.onFailure}"`);
    if (!(handler.timeout > 0 && handler.timeout <= 120)) problems.push(`${h.event} hook has no timeout of 120 s or less`);
  }
  return problems;
}

const load = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));

describe('.claude/settings.json', () => {
  it('has every required permission rule, bypass mode disabled, and both hooks wired', () => {
    assert.deepStrictEqual(settingsProblems(load()), []);
  });
  it('declares the published settings schema', () => {
    assert.strictEqual(load().$schema, 'https://json.schemastore.org/claude-code-settings.json');
  });
});

describe('the wiring check catches each gap (fixtures)', () => {
  const cases = [
    ['a removed deny rule', (s) => { s.permissions.deny = s.permissions.deny.filter((r) => r !== 'PowerShell(devpanel exec*)'); }, /deny lacks PowerShell\(devpanel exec\*\)/],
    ['a removed ask rule', (s) => { s.permissions.ask = s.permissions.ask.filter((r) => r !== 'Edit(/.githooks/**)'); }, /ask lacks Edit\(\/\.githooks\/\*\*\)/],
    ['bypass mode left enabled', (s) => { delete s.permissions.disableBypassPermissionsMode; }, /disableBypassPermissionsMode/],
    ['a removed PreToolUse hook', (s) => { s.hooks.PreToolUse = []; }, /PreToolUse .* does not run node \.claude\/hooks\/guard\.js/],
    ['a guard that fails open', (s) => { s.hooks.PreToolUse[0].hooks[0].onFailure = 'continue'; }, /onFailure is not "block"/],
    ['a narrowed matcher', (s) => { s.hooks.PostToolUse[0].matcher = 'Write'; }, /PostToolUse "Edit\|Write" does not run/],
  ];
  for (const [name, mutate, re] of cases) {
    it(`flags ${name}`, () => {
      const s = clone(load());
      mutate(s);
      assert.match(settingsProblems(s).join('\n'), re);
    });
  }
});

describe('/verify skill', () => {
  it('exists, is named verify, and runs tools/check.ps1', () => {
    const text = fs.readFileSync(SKILL, 'utf8');
    assert.match(text, /^---\r?\nname: verify\r?\ndescription: \S.+\r?\n---/);
    assert.match(text, /powershell -NoProfile -ExecutionPolicy Bypass -File tools\/check\.ps1/);
  });
});
