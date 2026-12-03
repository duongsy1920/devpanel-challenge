#!/usr/bin/env node
'use strict';
/**
 * PostToolUse check for Edit | Write (INVARIANTS I9, I10, and I14, I16, I19, I21 through P3), using tools/lib/checks.js:
 *   P1 bash scripts (.sh, or a #! line naming bash/sh): LF endings, bash -n through Git Bash
 *   P2 part3-hindsight-ovh/values-ovh.yaml: helm lint + helm template against the pinned upstream chart
 *   P3 a file of the own chart (part3-hindsight-ovh/chart/hindsight) or values-hindsight2.yaml: helm lint +
 *      helm template with every value set, and the render checks R1-R7 (I14, I16, I19, I21)
 * Exit 2 + stderr: Claude sees the problem (the edit already happened). Exit 0, no output: nothing to say.
 * Files changed through shell commands are not seen here; tools/check.ps1 (/verify) checks everything.
 */
const fs = require('fs');
const path = require('path');
const { checkFile } = require('../../tools/lib/checks.js');

let code = 0;
let message = '';
try {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^﻿/, ''));
  const file = (payload.tool_input || {}).file_path;
  if (file) {
    const abs = path.resolve(payload.cwd || process.cwd(), file);
    const r = checkFile(abs);
    if (r && r.problems.length) {
      code = 2;
      message = `post-edit ${r.kind} check failed for ${file}:\n  ${r.problems.join('\n  ')}\nFix it and save again; /verify (tools/check.ps1) re-checks the whole repo.`;
    }
  }
} catch (err) {
  code = 2;
  message = `post-edit.js could not check this edit (${err.message}); run /verify.`;
}
if (message) fs.writeSync(2, `${message}\n`);
process.exit(code);
