const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DEFAULTS, loadSettings } = require('../src/core/settings');
test('defaults match spec values', () => {
  for (const [k, v] of Object.entries({ port: 5300, maxAssign: 120, taskTimeoutMs: 600000, wakeHoldMs: 5000, museHeartbeatMs: 20000, museDeadMs: 45000, refMaxChars: 30000 }))
    assert.equal(DEFAULTS[k], v, k);
  assert.match(DEFAULTS.dataDir, /CouncilWeb$/);
});
test('corrupt settings backed up and defaults used', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-')), f = path.join(d, 'settings.json');
  fs.writeFileSync(f, '{bad');
  assert.equal(loadSettings(f).maxAssign, 120);
  assert.ok(fs.existsSync(path.join(d, 'settings.bad.json')));
});
