'use strict';
// Part 3's own chart (I10, post-edit P3) and the render checks R1-R7 (I14, I16, I19, I21). Every bad fixture
// fails with exactly its rule, the good ones pass, the upstream chart's default render is caught, and the
// real chart renders clean with every value set. The last block checks in the render what the cluster tests
// (test-hindsight.ps1, helm test) check after install (I13, I15, I20, I22), so a regression shows before it.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('../lib/checks.js');
const P = require('../lib/policy.js');

const FIX = path.join(__dirname, 'fixtures');
const read = (dir, name) => fs.readFileSync(path.join(FIX, dir, name), 'utf8');
const codes = (errs) => errs.map((e) => e.split(' ')[0]).join(',');
const render = (name) => codes(C.checkRendered(read('render', name)));
const podsec = (name) => codes(C.checkPodSecurity(read('podsec', name)));
const OWN = path.join(P.PROJECT_DIR, P.OWN_CHART.dir);
const OWN_VALUES = P.OWN_CHART.values.map((v) => path.join(P.PROJECT_DIR, v));
const UPSTREAM = path.join(P.CACHE_DIR, `hindsight-${P.HINDSIGHT_CHART.version}`, 'hindsight');
const noUpstream = !fs.existsSync(path.join(UPSTREAM, 'Chart.yaml')) && 'upstream chart not cached: run tools/check.ps1 once with network access';
const helm = (...args) => spawnSync('helm', args, { encoding: 'utf8', maxBuffer: 1 << 26 });

describe('render check R1-R5 (I16, I19)', () => {
  it('good.yaml passes', () => assert.strictEqual(render('good.yaml'), ''));
  it('R1: a rendered Secret fails', () => assert.strictEqual(render('bad-r1-secret-object.yaml'), 'R1'));
  it('R2: a literal and a ConfigMap-sourced secret env both fail', () => assert.strictEqual(render('bad-r2-literal-value.yaml'), 'R2,R2'));
  it('R3: envFrom of a whole Secret fails', () => assert.strictEqual(render('bad-r3-envfrom-secret.yaml'), 'R3'));
  it('R4: a password inside a URL fails', () => assert.strictEqual(render('bad-r4-url-password.yaml'), 'R4'));
  it('R5: a pod without enableServiceLinks: false fails, once per document', () => assert.strictEqual(render('bad-r5-service-links.yaml'), 'R5'));
});

describe('pod security check R6-R7 (I14, I21)', () => {
  it('hardened pods with a 600 s api startup probe pass', () => assert.strictEqual(podsec('good.yaml'), ''));
  it('R6: one unhardened container without seccomp fails 3 settings and seccomp', () => assert.strictEqual(podsec('bad-r6-unhardened-container.yaml'), 'R6,R6,R6,R6'));
  it('R7: an api startup probe shorter than 600 s fails', () => assert.strictEqual(podsec('bad-r7-short-startup-probe.yaml'), 'R7'));
});

describe('the upstream chart, the case these checks exist for', () => {
  it('its default render (bundled PostgreSQL) is caught: R3, R4, R5 and R6', { skip: noUpstream }, () => {
    const r = helm('template', 'x', UPSTREAM, '--set', 'existingSecret=x');
    assert.strictEqual(r.status, 0, r.stderr);
    const got = new Set(codes([...C.checkRendered(r.stdout), ...C.checkPodSecurity(r.stdout)]).split(','));
    for (const code of ['R3', 'R4', 'R5', 'R6']) assert.ok(got.has(code), `${code} missing, got ${[...got]}`);
  });
});

describe('Part 3 own chart (P3)', () => {
  it('lints, renders and passes R1-R7 with every value set', () => assert.deepStrictEqual(C.checkOwnChart(), []));

  it('fails when a template renders a Secret (R1) and when a template does not render', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'own-chart-'));
    try {
      const dir = path.join(tmp, 'hindsight');
      fs.cpSync(OWN, dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'templates', 'zz-secret.yaml'), 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: x\nstringData:\n  k: v\n');
      assert.match(C.checkOwnChart(dir, OWN_VALUES).join('\n'), /R1 /);
      fs.writeFileSync(path.join(dir, 'templates', 'zz-secret.yaml'), '{{ .Values.nope.deeper }}\n');
      assert.match(C.checkOwnChart(dir, OWN_VALUES).join('\n'), /helm (lint|template)/);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('post-edit runs it for a chart file and for the install values; values-ovh.yaml stays on the upstream chart', () => {
    for (const f of [path.join(OWN, 'templates', 'ingress.yaml'), OWN_VALUES[0]]) {
      const r = C.checkFile(f);
      assert.strictEqual(r.kind, 'chart', f);
      assert.deepStrictEqual(r.problems, [], f);
    }
    assert.strictEqual(P.HINDSIGHT_CHART.valuesRe.test('part3-hindsight-ovh/values-hindsight2.yaml'), false);
    assert.strictEqual(P.HINDSIGHT_CHART.valuesRe.test('part3-hindsight-ovh/values-ovh.yaml'), true);
  });

  it('checks.js --render and --podsec fail a bad fixture with its rule; the good one passes', () => {
    const cli = (f) => spawnSync(process.execPath, [path.join(P.PROJECT_DIR, 'tools', 'lib', 'checks.js'), '--render', f], { encoding: 'utf8' });
    const bad = cli(path.join(FIX, 'render', 'bad-r3-envfrom-secret.yaml'));
    assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /^FAIL render \S*bad-r3-envfrom-secret\.yaml -> R3 /m);
    const good = cli(path.join(FIX, 'render', 'good.yaml'));
    assert.strictEqual(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /^PASS render \S*good\.yaml$/m);
    const pod = spawnSync(process.execPath, [path.join(P.PROJECT_DIR, 'tools', 'lib', 'checks.js'), '--podsec',
      path.join(FIX, 'podsec', 'bad-r7-short-startup-probe.yaml')], { encoding: 'utf8' });
    assert.strictEqual(pod.status, 1, pod.stdout + pod.stderr);
    assert.match(pod.stdout, /^FAIL podsec \S*bad-r7-short-startup-probe\.yaml -> R7 /m);
  });

  // Windows PowerShell 5.1 writes `helm template ... > x.yaml` as UTF-16LE with a BOM. Read as UTF-8, the
  // render matched no rule and a failing render passed (found preparing the Part 3 demo, AI-NOTES 34).
  it('checks.js --render reads a render saved by Windows PowerShell (UTF-16LE) and still fails it', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'render-utf16-'));
    try {
      const f = path.join(tmp, 'bad-r3-utf16.yaml');
      fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(read('render', 'bad-r3-envfrom-secret.yaml'), 'utf16le')]));
      const r = spawnSync(process.execPath, [path.join(P.PROJECT_DIR, 'tools', 'lib', 'checks.js'), '--render', f], { encoding: 'utf8' });
      assert.strictEqual(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /^FAIL render \S*bad-r3-utf16\.yaml -> R3 /m);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('in the render, what the cluster tests check after install', () => {
  const r = helm('template', P.OWN_CHART.release, OWN, '-f', OWN_VALUES[0]);
  const docs = String(r.stdout).split(/^---\s*$/m);
  const doc = (kind, name) => docs.find((d) => new RegExp(`^kind: ${kind}\\s*$`, 'm').test(d) && new RegExp(`^  name: ${name}\\s*$`, 'm').test(d)) || '';
  const rel = P.OWN_CHART.release;

  it('renders', () => assert.strictEqual(r.status, 0, r.stderr));
  it('I13: the control plane listens on 3000 (container, env, Service)', () => {
    const dep = doc('Deployment', `${rel}-control-plane`);
    assert.match(dep, /containerPort: 3000\b/);
    assert.match(dep, /- name: HINDSIGHT_CP_PORT\s+value: "3000"/);
    assert.match(doc('Service', `${rel}-control-plane`), /port: 3000\b/);
  });
  it('I15: the Ingress serves HTTPS only and redirects HTTP with 301', () => {
    const ing = doc('Ingress', rel);
    assert.match(ing, /konghq\.com\/protocols: https\s*$/m);
    assert.match(ing, /konghq\.com\/https-redirect-status-code: "301"/);
  });
  it('I20: authentication is on: an API key on the api, an access key on the UI, both from the Secret', () => {
    assert.match(doc('Deployment', `${rel}-api`), /- name: HINDSIGHT_API_TENANT_EXTENSION\s+value: "[^"]*:ApiKeyTenantExtension"/);
    assert.match(doc('Deployment', `${rel}-api`), /- name: HINDSIGHT_API_TENANT_API_KEY\s+valueFrom:\s+secretKeyRef:/);
    assert.match(doc('Deployment', `${rel}-control-plane`), /- name: HINDSIGHT_CP_ACCESS_KEY\s+valueFrom:\s+secretKeyRef:/);
  });
  it('I22: PostgreSQL, the api and the control plane each have their own NetworkPolicy', () => {
    for (const c of ['pg', 'api', 'control-plane']) assert.ok(doc('NetworkPolicy', `${rel}-${c}`), `no NetworkPolicy ${rel}-${c}`);
  });
});
