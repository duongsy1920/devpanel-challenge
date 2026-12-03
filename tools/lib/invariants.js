'use strict';
/**
 * Parser and validator for INVARIANTS.md (I11). Blocks start with "### I<n>." (rule) or "### F<n>." (fact);
 * fields are "- **Key:** value" bullets (the plain "Key: value" form is still read).
 *   rules: Rule, Enforced by, Proven by. Unless "Enforced by" says [not yet enforced], "Proven by" must
 *          name at least one *.test.js that exists in tools/tests.
 *   facts: Fact, Source, How checked, Checked (a real YYYY-MM-DD date, not in the future).
 */
const fs = require('fs');
const path = require('path');

const RULE_FIELDS = ['Rule', 'Enforced by', 'Proven by'];
const FACT_FIELDS = ['Fact', 'Source', 'How checked', 'Checked'];

function parseInvariants(text) {
  const rules = [];
  const facts = [];
  for (const block of String(text).split(/^(?=### )/m)) {
    const head = /^### ([IF])(\d+)\b/.exec(block);
    if (!head) continue;
    const fields = {};
    // "- **Label:** value" (renders as a list) or the older plain "Label: value".
    for (const m of block.matchAll(/^(?:[-*][ \t]+)?(\*\*)?([A-Z][A-Za-z ]+?):\1[ \t]*(.*)$/gm)) fields[m[2]] = m[3].trim();
    (head[1] === 'I' ? rules : facts).push({ id: `${head[1]}${head[2]}`, fields });
  }
  return { rules, facts };
}

const localToday = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD, local time

function validateInvariants(text, { testsDir, repoDir = path.resolve(testsDir, '..', '..'), today = localToday() } = {}) {
  const errors = [];
  const { rules, facts } = parseInvariants(text);
  const seen = new Set();
  for (const item of [...rules, ...facts]) {
    if (seen.has(item.id)) errors.push(`${item.id}: duplicate ID`);
    seen.add(item.id);
  }
  for (const r of rules) {
    for (const f of RULE_FIELDS) if (!r.fields[f]) errors.push(`${r.id}: missing "${f}:"`);
    const enforced = r.fields['Enforced by'] || '';
    const proven = r.fields['Proven by'] || '';
    if (!enforced || !proven || /\[not yet enforced\]/.test(enforced)) continue;
    // A bare name is a harness test in tools/tests; a path (part1-.../tests/x.test.js) is relative to the repo.
    const tests = proven.match(/[\w./-]+\.test\.js/g) || [];
    if (!tests.length) errors.push(`${r.id}: "Proven by:" names no *.test.js (or mark the rule [not yet enforced])`);
    for (const t of tests) {
      const file = t.includes('/') ? path.join(repoDir, t) : path.join(testsDir, t);
      if (!fs.existsSync(file)) errors.push(`${r.id}: ${t} does not exist${t.includes('/') ? '' : ' in tools/tests'}`);
    }
  }
  for (const f of facts) {
    for (const k of FACT_FIELDS) if (!f.fields[k]) errors.push(`${f.id}: missing "${k}:"`);
    const d = f.fields.Checked;
    if (!d) continue;
    const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
      && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
    if (!real) errors.push(`${f.id}: "Checked:" must be a real date as YYYY-MM-DD, got "${d}"`);
    else if (d > today) errors.push(`${f.id}: "Checked:" is in the future (${d} > ${today})`);
  }
  return errors;
}

module.exports = { parseInvariants, validateInvariants };
