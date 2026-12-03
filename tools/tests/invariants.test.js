'use strict';
// INVARIANTS.md stays complete (I11): every rule says what enforces it and which test proves it; every
// platform fact says where it comes from, how and when it was checked. Fixtures prove each gap is caught.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { validateInvariants, parseInvariants } = require('../lib/invariants.js');

const REPO = path.resolve(__dirname, '..', '..');
const TEXT = fs.readFileSync(path.join(REPO, 'INVARIANTS.md'), 'utf8');
const opts = { testsDir: __dirname, today: '2026-12-01' };

const RULE = '### I1. A rule\nRule: something must hold.\nEnforced by: guard.js G1\nProven by: guard.test.js\n';
const FACT = '### F1. A fact\nFact: something is true.\nSource: the CLI\nHow checked: ran it\nChecked: 2026-11-30\n';
const errorsFor = (text) => validateInvariants(text, opts);
// The same rule and fact as Markdown bullets, which render as a list instead of one run-on paragraph.
const RULE_B = '### I1. A rule\n- **Rule:** something must hold.\n- **Enforced by:** guard.js G1\n- **Proven by:** guard.test.js\n';
const FACT_B = '### F1. A fact\n- **Fact:** something is true.\n- **Source:** the CLI\n- **How checked:** ran it\n- **Checked:** 2026-11-30\n';
const LABELS = /^(Rule|Enforced by|Proven by|Fact|Source|How checked|Checked|Re-check):/;

describe('INVARIANTS.md as it is', () => {
  it('has no gaps', () => assert.deepStrictEqual(errorsFor(TEXT), []));
  it('writes every field as a bullet, so each rule and fact renders as a list in Markdown preview', () => {
    assert.deepStrictEqual(TEXT.split(/\r?\n/).filter((l) => LABELS.test(l)), []);
  });
  it('holds rules I1-I26: I13-I24 for Part 3, I25 [not yet enforced], I26 proven by the Part 1 tests', () => {
    const { rules } = parseInvariants(TEXT);
    assert.deepStrictEqual(rules.map((r) => r.id), Array.from({ length: 26 }, (_, i) => `I${i + 1}`));
    // Part 3 (Hindsight): every rule a machine checks is proven by the chart tests; the rest are the backlog.
    for (const r of rules.slice(12, 24)) {
      if (/\[not yet enforced\]/.test(r.fields['Enforced by'])) assert.match(r.fields['Proven by'], /nothing yet/, r.id);
      else assert.match(r.fields['Proven by'], /chart\.test\.js/, r.id);
    }
    assert.deepStrictEqual(rules.slice(12, 24).filter((r) => /\[not yet enforced\]/.test(r.fields['Enforced by'])).map((r) => r.id),
      ['I17', 'I18', 'I23', 'I24']);
    assert.match(rules[24].fields['Enforced by'], /\[not yet enforced\]/);
    assert.doesNotMatch(rules[25].fields['Enforced by'], /not yet enforced/);
    assert.match(rules[25].fields['Proven by'], /part1-ddev-devpanel-push\/tests\/data\.test\.js/);
  });
  it('enforces the Part 1 platform facts F3, F4, F5 with the Part 1 tests, and records F10-F13', () => {
    const { facts } = parseInvariants(TEXT);
    for (const id of ['F3', 'F4', 'F5']) {
      const f = facts.find((x) => x.id === id);
      assert.doesNotMatch(f.fields['Enforced by'], /not yet enforced/, id);
      assert.match(f.fields['Enforced by'], /part1-ddev-devpanel-push\/tests\//, id);
    }
    for (const id of ['F10', 'F11', 'F12', 'F13', 'F14']) assert.ok(facts.some((x) => x.id === id), `${id} recorded`);
  });
  it('F12 is proven by the end-to-end run, and F14 records the webhook answer with its source', () => {
    const { facts } = parseInvariants(TEXT);
    const f12 = facts.find((x) => x.id === 'F12');
    assert.match(f12.fields.Source, /end-to-end run/);
    assert.match(f12.fields['How checked'], /Import OK/);
    const f14 = facts.find((x) => x.id === 'F14');
    assert.match(f14.fields.Fact, /log_detail/);
    assert.match(f14.fields.Source, /30 Nov|2026-11-30/);
    assert.strictEqual(f14.fields.Checked, '2026-11-30');
  });
  it('documents every guard rule under the invariant guard.js reports it as', () => {
    const { RULE_TO_INVARIANT } = require('../../.claude/hooks/guard.js');
    const { rules } = parseInvariants(TEXT);
    for (const [g, i] of Object.entries(RULE_TO_INVARIANT)) {
      const rule = rules.find((r) => r.id === i);
      assert.ok(rule, `${i} missing`);
      assert.match(rule.fields['Enforced by'], new RegExp(`\\b${g}\\b`), `${g} is not named in ${i}'s Enforced by`);
    }
    for (const id of ['P1', 'P2', 'PC1', 'PC2', 'PC3']) assert.match(TEXT, new RegExp(`Enforced by:.*\\b${id}\\b`), id);
  });
});

describe('the validator catches each gap (fixtures)', () => {
  it('accepts a complete rule and fact', () => assert.deepStrictEqual(errorsFor(`${RULE}\n${FACT}`), []));
  const cases = [
    ['a fact without Source', FACT.replace(/^Source:.*\n/m, ''), /F1: missing "Source:"/],
    ['a fact without How checked', FACT.replace(/^How checked:.*\n/m, ''), /F1: missing "How checked:"/],
    ['a fact without a date', FACT.replace(/^Checked:.*\n/m, ''), /F1: missing "Checked:"/],
    ['a fact with an empty Source', FACT.replace(/^Source:.*$/m, 'Source:'), /F1: missing "Source:"/],
    ['a fact with an impossible date', FACT.replace('2026-11-30', '2026-13-45'), /F1: "Checked:" must be a real date/],
    ['a fact with a date that is not ISO', FACT.replace('2026-11-30', '30 Nov'), /F1: "Checked:" must be a real date/],
    ['a fact dated in the future', FACT.replace('2026-11-30', '2027-01-01'), /F1: "Checked:" is in the future/],
    ['a rule without Enforced by', RULE.replace(/^Enforced by:.*\n/m, ''), /I1: missing "Enforced by:"/],
    ['a rule without Proven by', RULE.replace(/^Proven by:.*\n/m, ''), /I1: missing "Proven by:"/],
    ['an enforced rule proven by no test file', RULE.replace('guard.test.js', 'review'), /I1: "Proven by:" names no \*\.test\.js/],
    ['a rule proven by a test file that does not exist', RULE.replace('guard.test.js', 'nope.test.js'), /I1: nope\.test\.js does not exist/],
    ['a duplicate ID', `${RULE}\n${RULE}`, /I1: duplicate ID/],
  ];
  for (const [name, text, re] of cases) {
    it(`rejects ${name}`, () => assert.match(errorsFor(text).join('\n'), re));
  }
  it('accepts a rule proven by a part test file that exists, and rejects a missing one', () => {
    const repo = fs.mkdtempSync(path.join(require('os').tmpdir(), 'invariants-'));
    fs.mkdirSync(path.join(repo, 'part9-x', 'tests'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'part9-x', 'tests', 'a.test.js'), '');
    const o = { ...opts, repoDir: repo };
    try {
      assert.deepStrictEqual(validateInvariants(RULE.replace('guard.test.js', 'part9-x/tests/a.test.js'), o), []);
      assert.match(validateInvariants(RULE.replace('guard.test.js', 'part9-x/tests/b.test.js'), o).join('\n'),
        /I1: part9-x\/tests\/b\.test\.js does not exist/);
    } finally { fs.rmSync(repo, { recursive: true, force: true }); }
  });
  it('reads the bullet form "- **Label:** value" exactly like the plain form "Label: value"', () => {
    assert.deepStrictEqual(errorsFor(`${RULE_B}\n${FACT_B}`), []);
    assert.deepStrictEqual(parseInvariants(`${RULE_B}\n${FACT_B}`), parseInvariants(`${RULE}\n${FACT}`));
  });
  it('catches the same gaps in the bullet form', () => {
    assert.match(errorsFor(FACT_B.replace(/^- \*\*Source:\*\*.*\n/m, '')).join('\n'), /F1: missing "Source:"/);
    assert.match(errorsFor(FACT_B.replace(/^- \*\*How checked:\*\*.*\n/m, '')).join('\n'), /F1: missing "How checked:"/);
    assert.match(errorsFor(FACT_B.replace('2026-11-30', '30 Nov')).join('\n'), /F1: "Checked:" must be a real date/);
    assert.match(errorsFor(RULE_B.replace(/^- \*\*Enforced by:\*\*.*\n/m, '')).join('\n'), /I1: missing "Enforced by:"/);
    assert.match(errorsFor(RULE_B.replace('guard.test.js', 'nope.test.js')).join('\n'), /I1: nope\.test\.js does not exist/);
  });
  it('accepts a [not yet enforced] rule with no test yet', () => {
    const text = RULE.replace('guard.js G1', '[not yet enforced] (backlog)').replace('guard.test.js', 'nothing yet');
    assert.deepStrictEqual(errorsFor(text), []);
  });
});
