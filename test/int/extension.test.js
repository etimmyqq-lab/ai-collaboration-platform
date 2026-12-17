const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');
const { createApp, EXT_ID } = require('../../src/server/server');
const { DEFAULTS } = require('../../src/core/settings');

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(fs.existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(200); } };

let app, meta, metaUrl, chrome, cdp, d;
function pipeCdp(c) {
  let id = 0, buf = ''; const wait = new Map();
  c.stdio[4].on('data', x => { buf += x; let i; while ((i = buf.indexOf('\0')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } } });
  return (method, params = {}, sessionId) => new Promise(r => { const n = ++id; wait.set(n, r); c.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0'); });
}
async function evalIn(urlPrefix, expression) {
  const { result } = await cdp('Target.getTargets');
  const t = result.targetInfos.find(x => x.url.startsWith(urlPrefix) && x.type === 'page');
  if (!t) return undefined;
  const { result: { sessionId } } = await cdp('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  await cdp('Target.detachFromTarget', { sessionId });
  return r.result?.result?.value;
}

test.before(async () => {
  d = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-ext-'));
  process.env.FAKE_HERDR_STATE = path.join(d, 'herdr.json'); delete process.env.FAKE_HERDR_LOG;
  meta = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(fs.readFileSync(path.join(__dirname, '../fixtures/fake-meta.html'))); });
  await new Promise(r => meta.listen(0, '127.0.0.1', r)); metaUrl = `http://127.0.0.1:${meta.address().port}/`;
  app = createApp({ settings: { ...DEFAULTS, port: 0, dataDir: d, pollMs: 200, museDeadMs: 3000 }, herdrBin: process.execPath, herdrPrefix: [path.join(__dirname, '../fixtures/fake-herdr.js')], ensureAgyMcp: async () => {} });
  const port = await app.listen();
  // 測試版擴充功能：另外允許 127.0.0.1（假 meta 頁）
  const ext = path.join(d, 'ext'); fs.cpSync(path.join(__dirname, '../../extension'), ext, { recursive: true });
  const mf = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  mf.content_scripts[0].matches.push('http://127.0.0.1/*'); mf.host_permissions.push('http://127.0.0.1/*');
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(mf));
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${path.join(d, 'profile')}`, '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  cdp = pipeCdp(chrome);
  const r = await cdp('Extensions.loadUnpacked', { path: ext });
  assert.equal(r.result?.id, EXT_ID, JSON.stringify(r));
  await cdp('Target.createTarget', { url: `chrome-extension://${EXT_ID}/options.html` });
  await sleep(1000);
  const token = fs.readFileSync(path.join(d, 'ext_token.txt'), 'utf8').trim();
  await evalIn(`chrome-extension://${EXT_ID}/options.html`, `chrome.storage.local.set(${JSON.stringify({ port, token, museUrl: metaUrl, heartbeatMs: 500 })}).then(() => 'ok')`);
});
test.after(() => { chrome?.kill(); app?.close(); meta?.close(); });

const museTasks = () => app.board.snapshot().tasks.filter(t => t.to === 'muse');
const userCount = () => evalIn(metaUrl, `document.querySelectorAll('[data-message-role=user]').length`);

test('task delivered once and reply returned', async () => {
  await until(() => app.muse.connected);
  app.runtime.prepare({ task: '審查', cwd: d, mode: 'review', members: ['muse'] });
  app.runtime.launch();
  await until(() => evalIn(metaUrl, `!!document.querySelector('[data-testid=composer-input]')`));
  const c = app.runtime.creds.coordinator;
  app.board.call(c, 'inbox');
  assert.equal(app.board.call(c, 'assign', { tasks: [{ to: 'muse', task: '請用一句話評估這個設計' }] }).ok, true);
  await until(() => museTasks()[0]?.status === 'replied', 60000);
  const reply = app.board.snapshot().messages.find(m => m.kind === 'reply' && m.from === 'muse');
  assert.match(reply.text, /收到 \d+ 字/); assert.match(reply.text, /\*\*重點\*\*/);
  assert.equal(await userCount(), 1);
});
test('duplicate task id not resent', async () => {
  app.muse.resendLast();
  await sleep(2500);
  assert.equal(await userCount(), 1);
});
test('heartbeat keeps connection', async () => {
  await sleep(3500); // > museDeadMs
  assert.equal(app.muse.connected, true);
  assert.notEqual(app.board.snapshot().seats.muse.herdr, 'unknown');
});
test('coordinator peeks Muse buttons and clicks one; verification buttons are hidden and refused', async () => {
  await evalIn(metaUrl, `window.__clicks = 0; const b = document.createElement('button'); b.textContent = 'Regenerate'; b.onclick = () => window.__clicks++; document.body.append(b);
    const v = document.createElement('button'); v.textContent = 'Verify you are human'; v.onclick = () => window.__clicks += 100; document.body.append(v); 1`);
  const c = app.runtime.creds.coordinator;
  const peek = await app.runtime.act(c, 'peek', { seat: 'muse' });
  assert.equal(peek.ok, true, peek.error);
  const id = Number(/\[(\d+)\] Regenerate/.exec(peek.text)?.[1]);
  assert.ok(id, peek.text); assert.doesNotMatch(peek.text, /Verify/);
  const stale = await app.runtime.act(c, 'press', { seat: 'muse', button: id, label: 'Delete chat', kind: 'tool_permission', reason: 'x' });
  assert.equal(stale.ok, false);
  const r = await app.runtime.act(c, 'press', { seat: 'muse', button: id, label: 'Regenerate', kind: 'tool_permission', reason: '重新產生' });
  assert.equal(r.ok, true, r.error);
  assert.equal(await evalIn(metaUrl, 'window.__clicks'), 1);
  const bad = await app.runtime.act(c, 'press', { seat: 'muse', button: 9999, label: 'x', kind: 'tool_permission', reason: 'x' });
  assert.equal(bad.ok, false);
});
test('challenge title reports blocked', async () => {
  await evalIn(metaUrl, `document.title = 'Just a moment...'; 1`);
  app.board.call(app.runtime.creds.coordinator, 'assign', { tasks: [{ to: 'muse', task: '第二題' }] });
  await until(() => app.board.snapshot().seats.muse.herdr === 'blocked', 30000);
  assert.equal(await userCount(), 1);
});
