'use strict';
// Fake secrets, one per policy.SECRET_PATTERNS id, assembled at runtime so that no file in the repo
// contains a real-looking key (the pre-commit hook and GitHub secret scanning would flag it).
const x = (n) => 'a1B2'.repeat(n);
module.exports = Object.freeze({
  'pem-private-key': '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  'kubeconfig-credential': 'client-key' + '-data: ' + x(10),
  'kube-token': '    token' + ': ' + x(8),
  'jwt': 'ey' + 'J' + x(4) + '.ey' + 'J' + x(4) + '.sig',
  'anthropic-key': 'sk-' + 'ant-' + x(10),
  'github-token': 'gh' + 'p_' + x(10),
  'secret-assignment': 'DP_ACCESS' + '_TOKEN=' + x(5),
});
