const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  port: 5300,
  maxAssign: 120,
  taskTimeoutMs: 600000,
  wakeHoldMs: 5000,
  wakeRetryMs: 30000,
  museHeartbeatMs: 20000,
  museDeadMs: 45000,
  museTaskMs: 360000,
  refMaxChars: 30000,
  pollMs: 2000,
  dataDir: path.join(process.env.LOCALAPPDATA || require('node:os').homedir(), 'CouncilWeb'),
});

function saveSettings(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}
function loadSettings(file) {
  if (!fs.existsSync(file)) { saveSettings(file, DEFAULTS); return { ...DEFAULTS }; }
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch { fs.copyFileSync(file, path.join(path.dirname(file), 'settings.bad.json')); return { ...DEFAULTS }; }
}
module.exports = { DEFAULTS, loadSettings, saveSettings };
