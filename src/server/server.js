// 後端：127.0.0.1 HTTP＋WebSocket。UI 走 cookie，/bus 走席位憑證，/muse 走擴充功能金鑰。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { WebSocketServer } = require('ws');
const { Board, ROLE_TOOLS } = require('../core/board');
const { toolsFor } = require('../core/tools');
const { DEFAULTS, loadSettings } = require('../core/settings');
const { markInterrupted } = require('../core/eventlog');
const { Herdr, cleanEnv } = require('../herdr/herdr');
const { Runtime } = require('./runtime');
const { Projects } = require('../core/projects');
const { prepareWorktrees } = require('../core/worktrees');
const { MuseBridge } = require('./muse');
const { createAuth, loadOrCreateExtToken, resetExtToken } = require('./auth');

const EXT_ID = 'loheallgknkaglfiomjbhfephlhcdnmk'; // extension/manifest.json 的 key 算出的固定 ID
const UI_DIR = path.join(__dirname, '../ui');
const XTERM_DIR = path.join(path.dirname(require.resolve('@xterm/xterm/package.json')));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const MEMBERS = ['claude', 'codex', 'agt', 'muse'];

function createApp({ settings = DEFAULTS, herdrBin, herdrPrefix = [], ensureAgyMcp } = {}) {
  const herdr = new Herdr({ ...(herdrBin ? { bin: herdrBin } : {}), prefixArgs: herdrPrefix });
  const board = new Board({ settings });
  const projects = new Projects(path.join(settings.dataDir, 'projects'));
  const extFile = path.join(settings.dataDir, 'ext_token.txt');
  let auth, port, runtime, starting = false; // starting：準備 worktree 要好幾秒，期間擋掉第二次開場
  const sockets = { events: new Set() };

  // 確保 council session 的伺服器在跑：沒有就用 pty 掛一個 client 起來（session 在 client 斷線後仍存在）
  async function ensureSession() {
    try { await herdr.panes(); return; } catch { /* 尚未啟動 */ }
    const pty = require('@lydell/node-pty');
    const t = pty.spawn(herdr.bin, [...herdr.prefixArgs, 'session', 'attach', herdr.session], { cols: 200, rows: 50, env: cleanEnv() });
    try {
      for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 500)); try { await herdr.panes(); return; } catch { /* 等 */ } }
      throw new Error('herdr session 啟動逾時');
    } finally { t.kill(); }
  }

  const broadcast = o => { const s = JSON.stringify(o); for (const w of sockets.events) if (w.readyState === 1) w.send(s); };
  board.on('state', state => broadcast({ type: 'state', state }));
  board.on('ask', a => broadcast({ type: 'ask', ...a }));
  board.on('end', e => broadcast({ type: 'end', status: e.status, conclusion: e.conclusion, dir: e.dir }));
  // 專案記憶卡：每次 finish 一張；停止時若最後一次 finish 之後還有做事（或從沒 finish）再留一張
  const addCard = (status, memory, conclusion) => {
    if (memory == null) return;
    const topic = board.finishCount > 1 && status === 'done' ? `${board.task.split('\n')[0].slice(0, 60)}（第 ${board.finishCount} 輪修改）` : board.task.split('\n')[0].slice(0, 80);
    try { projects.addCard(board.cwd, { sessionId: board.sessionId, topic, mode: board.mode, members: board.members, status, memory, conclusion, dir: board.log.dir }); }
    catch (err) { broadcast({ type: 'error', text: `專案記憶寫入失敗：${err.message}` }); }
  };
  board.on('finish', f => addCard('done', f.memory, f.conclusion));
  board.on('end', e => addCard(e.status, e.memory, e.conclusion));

  const send = (res, code, body, headers = {}) => {
    const isStr = typeof body === 'string' || Buffer.isBuffer(body);
    res.writeHead(code, { 'content-type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(isStr ? body : JSON.stringify(body));
  };
  const readJson = req => new Promise((resolve, reject) => {
    let b = ''; req.on('data', d => { b += d; if (b.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new Error('JSON 格式錯誤')); } });
  });
  const serveFile = (res, root, rel) => {
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not found');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  };

  async function startInner(b) {
    const task = String(b.task ?? '').trim(), cwd = String(b.cwd ?? ''), mode = ['edit', 'build'].includes(b.mode) ? b.mode : 'review';
    const members = Array.isArray(b.members) ? [...new Set(b.members)] : [];
    if (!task) throw Object.assign(new Error('請輸入議題'), { code: 400 });
    if (!members.length || members.some(m => !MEMBERS.includes(m))) throw Object.assign(new Error(`參與者只能是 ${MEMBERS.join(', ')}`), { code: 400 });
    if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw Object.assign(new Error('工作目錄不存在'), { code: 400 });
    if (board.active) throw Object.assign(new Error('已有進行中的場次'), { code: 409 });
    const press = ['all', 'mode', 'safe', 'off'].includes(b.press) ? b.press : 'mode';
    let wt = null;
    if (mode === 'build') {
      const coders = members.filter(m => m !== 'muse');
      if (!coders.length) throw Object.assign(new Error('多人同時寫程式至少要選一位 Claude、Codex 或 AGT'), { code: 400 });
      const d = new Date(), p2 = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
      // 上一場的終端機還停在各自的 worktree 裡（Windows 會鎖住資料夾）：先收掉 council session 再準備
      if ((await herdr.agents().catch(() => [])).length) await herdr.resetSession();
      try { wt = await prepareWorktrees({ cwd, seats: coders, root: path.join(settings.dataDir, 'worktrees'), stamp }); }
      catch (e) { throw Object.assign(new Error(e.git ? `git 失敗：${e.message}` : e.message), { code: 400 }); }
      if (board.active) throw Object.assign(new Error('已有進行中的場次'), { code: 409 });
    }
    runtime.prepare({ task, cwd, mode, members, press, wt, memory: projects.contextFor(cwd) });
    if (wt?.initialized) board.system(`工作目錄原本不是 git 專案（或還沒有任何 commit），平台已執行 git init 並把現有檔案 commit 成「council: 初始快照」，各成員從這裡開分支。`);
    runtime.launch().catch(e => broadcast({ type: 'error', text: `啟動席位失敗：${e.message}` }));
    return { ok: true };
  }
  const api = {
    async start(b) {
      if (starting) throw Object.assign(new Error('正在開場中，請稍候'), { code: 409 });
      starting = true;
      try { return await startInner(b); } finally { starting = false; }
    },

    pause: () => (board.pause(), { ok: true }),
    resume: () => (board.resume(), { ok: true }),
    stop: () => (board.stop(), { ok: true }),
    chair: b => (board.chair(String(b.text ?? '')), { ok: true }),
    answer: b => (board.answer(Number(b.questionId), String(b.text ?? '')), { ok: true }),
    'add-assign': b => (board.addAssign(Math.max(1, Number(b.n) || 0)), { ok: true }),
    skip: b => (board.skip(Number(b.taskId)), { ok: true }),
    takeover: b => (board.takeover(String(b.seat), !!b.on), { ok: true }),
    'projects/delete-card': b => { if (!projects.deleteCard(String(b.id), String(b.cardId))) throw new Error('找不到這張記憶卡'); return { ok: true }; },
    'ext-token/reset': () => { const t = resetExtToken(extFile); auth.setExtToken(t); return { ok: true, token: t }; },
  };

  async function handle(req, res) {
    if (!auth.checkHost(req)) return send(res, 403, 'forbidden host');
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    // MCP 轉接器（Node fetch，不帶 Origin；瀏覽器來的一律拒絕）
    if (p.startsWith('/bus/')) {
      if (req.method !== 'POST' || req.headers.origin) return send(res, 403, { ok: false, error: 'forbidden' });
      const body = await readJson(req).catch(() => ({}));
      const cred = runtime.credFor(body);
      if (p === '/bus/tools') {
        const seat = cred && board.seatForCred(cred);
        return send(res, 200, { tools: seat ? toolsFor(ROLE_TOOLS[seat === 'coordinator' ? 'coordinator' : 'member']) : [] });
      }
      if (p === '/bus/call') {
        if (!cred) return send(res, 200, { ok: false, error: '沒有有效的協作憑證（場次可能已結束）' });
        const tool = String(body.tool);
        return send(res, 200, tool === 'peek' || tool === 'press' ? await runtime.act(cred, tool, body.args) : board.call(cred, tool, body.args));
      }
      return send(res, 404, {});
    }
    // start.cmd 再次執行時用本機檔案裡的啟動金鑰換一次性碼
    if (p === '/launch' && req.method === 'POST') {
      if (req.headers.origin || req.headers['x-launch-token'] !== app.launchToken) return send(res, 403, 'forbidden');
      return send(res, 200, { code: auth.newLaunchCode() });
    }
    if (p === '/' && url.searchParams.has('code')) {
      const v = auth.exchange(url.searchParams.get('code'));
      if (!v) return send(res, 403, '啟動碼無效或已過期，請重新執行 start.cmd');
      return send(res, 302, '', { location: '/', 'set-cookie': auth.cookieHeader(v) });
    }
    if (!auth.checkUi(req)) return send(res, 403, '請用 start.cmd 開啟協作');
    if (p === '/') return serveFile(res, UI_DIR, 'index.html');
    if (p.startsWith('/ui/')) return serveFile(res, UI_DIR, decodeURIComponent(p.slice(4)));
    if (p.startsWith('/xterm/')) return serveFile(res, XTERM_DIR, decodeURIComponent(p.slice(7)));
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, board.snapshot());
    if (p === '/api/projects' && req.method === 'GET') return send(res, 200, { projects: projects.list() });
    if (p === '/api/projects/get' && req.method === 'GET') { const one = projects.get(url.searchParams.get('id')); return one ? send(res, 200, one) : send(res, 404, { ok: false, error: '找不到這個專案' }); }
    if (p === '/api/projects/lookup' && req.method === 'GET') return send(res, 200, projects.lookup(url.searchParams.get('cwd') || '.') ?? { count: 0 });
    if (p === '/api/ext-token' && req.method === 'GET') return send(res, 200, { token: loadOrCreateExtToken(extFile), extId: EXT_ID });
    const name = p.startsWith('/api/') && p.slice(5);
    if (name && api[name] && req.method === 'POST') {
      try { return send(res, 200, await api[name](await readJson(req))); }
      catch (e) { return send(res, e.code === 400 || e.code === 409 ? e.code : 400, { ok: false, error: e.message }); }
    }
    return send(res, 404, 'not found');
  }

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  // 每席自己的終端機：herdr terminal session control 的串流（畫面上不再出現 herdr TUI）
  // 每格只留一條連線：新分頁連上就用 4001 關掉舊的（herdr --takeover 本來也會踢掉舊的，這樣才不會兩頁互搶）
  const TERM_SEATS = ['coordinator', 'claude', 'codex', 'agt'];
  const terms = new Map(); // seat -> { ws, stop }
  const clampInt = (v, lo, hi, d) => { if (v === null || v === undefined || v === '') return d; const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const closeTerms = (code = 1000, why = '') => { for (const t of [...terms.values()]) t.stop(code, why); terms.clear(); };
  board.on('end', () => closeTerms(4002, 'ended'));
  function onTerm(ws, url) {
    ws.on('error', () => {});
    const seat = url.searchParams.get('seat') ?? '';
    let cols = clampInt(url.searchParams.get('cols'), 20, 500, 100), rows = clampInt(url.searchParams.get('rows'), 5, 200, 30);
    const bye = (text, code) => { if (ws.readyState === 1) ws.send(text); if (ws.readyState <= 1) ws.close(code); };
    if (!TERM_SEATS.includes(seat) || !board.active || !Object.hasOwn(board.seats, seat)) return bye('（沒有這個席位）', 4000);
    if (!Object.hasOwn(runtime.panes, seat)) return bye('（還沒啟動）', 4004);
    let c, closed = false;
    // 同步收掉：舊連線的 terminalId 查詢晚回來時也不會再開 control 把新的踢掉
    const stop = (code, why) => { closed = true; c?.kill(); if (terms.get(seat)?.ws === ws) terms.delete(seat); if (ws.readyState <= 1) ws.close(code, why); };
    terms.get(seat)?.stop(4001, 'replaced');
    terms.set(seat, { ws, stop });
    ws.on('close', () => stop());
    herdr.terminalId(runtime.panes[seat]).then(tid => {
      if (closed || terms.get(seat)?.ws !== ws) return;
      if (typeof tid !== 'string' || !tid || tid.startsWith('-')) return bye('（找不到終端機）', 4004);
      c = herdr.control(tid, { cols, rows });
      c.onData(b => {
        if (ws.readyState !== 1) return;
        // ponytail: 瀏覽器跟不上（背景分頁）就斷線，前端重連會拿到整頁重繪；要更細再做 pause/resume
        if (ws.bufferedAmount > 8 << 20) { c.kill(); return ws.terminate(); }
        ws.send(b);
      });
      c.onExit(() => { if (!closed) stop(1011, 'control exited'); });
    }).catch(e => { if (!closed) bye(`（herdr 無法連線：${e.message}）`, 1011); });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'resize') { cols = clampInt(m.cols, 20, 500, cols); rows = clampInt(m.rows, 5, 200, rows); c?.resize(cols, rows); return; }
      if (!c || m.t !== 'in' || typeof m.d !== 'string' || m.d.length > 65536) return;
      if (!c.input(m.d)) return stop(1013, 'input backlog'); // herdr 收不下（極端貼上）就斷線重連
      if (m.typed) board.userTyped(seat); // 前端只在真的按鍵／貼上時帶 typed
    });
  }
  function onUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://x');
    const deny = () => { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); };
    if (url.pathname === '/muse') {
      if (!auth.checkExt(req)) return deny();
      return wss.handleUpgrade(req, socket, head, ws => runtime.emit('muse-socket', ws));
    }
    if (!auth.checkUi(req) || !req.headers.origin) return deny();
    if (url.pathname === '/events') return wss.handleUpgrade(req, socket, head, ws => {
      sockets.events.add(ws); ws.on('close', () => sockets.events.delete(ws));
      ws.send(JSON.stringify({ type: 'state', state: board.snapshot() }));
    });
    if (url.pathname === '/term') return wss.handleUpgrade(req, socket, head, ws => onTerm(ws, url));
    deny();
  }

  const server = http.createServer((req, res) => handle(req, res).catch(e => { try { send(res, 500, e.message); } catch { /* 已送出 */ } }));
  server.on('upgrade', onUpgrade);
  runtime = new Runtime({ board, herdr, settings, port: settings.port, ensureAgyMcp, ensureSession });
  runtime.on('error', text => broadcast({ type: 'error', text }));
  const muse = new MuseBridge({ board, runtime, settings, notify: text => broadcast({ type: 'error', text }) });
  runtime.muse = muse;

  const app = {
    board, herdr, muse, get runtime() { return runtime; }, get auth() { return auth; },
    launchToken: crypto.randomBytes(24).toString('hex'),
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(settings.port, '127.0.0.1', () => {
          port = server.address().port; runtime.port = port;
          auth = createAuth({ host: `127.0.0.1:${port}`, extToken: loadOrCreateExtToken(extFile), extOrigin: `chrome-extension://${EXT_ID}` });
          resolve(port);
        });
      });
    },
    close() { closeTerms(); runtime.close(); muse.close(); if (board.active) board.stop(); for (const c of wss.clients) c.terminate(); server.close(); },
  };
  return app;
}

const openBrowser = url => execFile('cmd', ['/c', 'start', '', url], { windowsHide: true });

async function main() {
  let opts = { settings: loadSettings(path.join(DEFAULTS.dataDir, 'settings.json')) };
  const fake = process.env.COUNCIL_FAKE === '1' && require('./fake');
  if (fake) opts = fake.fakeOptions(opts.settings);
  const { settings } = opts;
  const tokenFile = path.join(settings.dataDir, 'launch_token.txt');
  const app = createApp(opts);
  if (fake) fake.attachFakeSeats(app);
  try {
    await app.listen();
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    // 已在執行：用啟動金鑰要一組新碼再開瀏覽器
    const r = await fetch(`http://127.0.0.1:${settings.port}/launch`, { method: 'POST', headers: { 'x-launch-token': fs.readFileSync(tokenFile, 'utf8').trim() } });
    const { code } = await r.json();
    openBrowser(`http://127.0.0.1:${settings.port}/?code=${code}`);
    return process.exit(0);
  }
  fs.writeFileSync(tokenFile, app.launchToken, { mode: 0o600 });
  markInterrupted(path.join(settings.dataDir, 'sessions'));
  const url = `http://127.0.0.1:${settings.port}/?code=${app.auth.newLaunchCode()}`;
  console.log(`AI Collaboration Platform 已啟動：http://127.0.0.1:${settings.port}（關閉此視窗即停止）${fake ? ' [假流程模式]' : ''}`);
  if (!process.argv.includes('--no-open')) openBrowser(url);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { createApp, EXT_ID };
