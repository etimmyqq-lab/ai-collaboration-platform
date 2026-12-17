// 驗證用：headless Chrome（CDP pipe）開議會頁面、可執行一段 JS、截圖。
// 用法：node scripts/shot.js <port> <launch_token.txt> <out.png> [page-script.js] [waitMs]
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const [port, tokenFile, out, scriptFile, waitMs = '1500'] = process.argv.slice(2);
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(fs.existsSync);

(async () => {
  const { code } = await (await fetch(`http://127.0.0.1:${port}/launch`, { method: 'POST', headers: { 'x-launch-token': fs.readFileSync(tokenFile, 'utf8').trim() } })).json();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-shot-'));
  const c = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--window-size=1600,900', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let id = 0, buf = ''; const wait = new Map(), events = [];
  c.stdio[4].on('data', d => { buf += d; let i; while ((i = buf.indexOf('\0')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else events.push(m); } });
  const send = (method, params = {}, sessionId) => new Promise(r => { const n = ++id; wait.set(n, r); c.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0'); });
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await s('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await s('Page.enable'); await s('Runtime.enable');
  await s('Page.navigate', { url: `http://127.0.0.1:${port}/?code=${code}` });
  await new Promise(r => setTimeout(r, 1500));
  if (scriptFile) {
    const r = await s('Runtime.evaluate', { expression: fs.readFileSync(scriptFile, 'utf8'), awaitPromise: true, returnByValue: true });
    console.log('script:', JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description));
  }
  await new Promise(r => setTimeout(r, Number(waitMs)));
  const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description);
  if (errs.length) console.log('page errors:', errs);
  const shot = await s('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log('saved', out);
  c.kill(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
