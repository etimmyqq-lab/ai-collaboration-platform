// herdr 驅動：一律 --session council、移除 HERDR_* 環境變數（避免巢狀限制）。
const { execFile, spawn } = require('node:child_process');

class HerdrError extends Error { constructor(code, message) { super(message || code); this.code = code; } }

function findBin() {
  try { return require('node:child_process').execFileSync('where', ['herdr'], { encoding: 'utf8' }).split(/\r?\n/).find(l => /\.exe$/i.test(l.trim()))?.trim() || 'herdr'; }
  catch { return 'herdr'; }
}
// ponytail: 也拿掉 NO_COLOR，否則從帶 NO_COLOR 的殼啟動時 herdr 內所有 CLI 都會變黑白
const cleanEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(HERDR|NO_COLOR$)/i.test(k)));
const findKey = (o, key) => { // 在 JSON 裡找第一個某欄位（herdr 各指令結構略有不同）
  if (!o || typeof o !== 'object') return undefined;
  if (key in o) return o[key];
  for (const v of Object.values(o)) { const r = findKey(v, key); if (r !== undefined) return r; }
};

class Herdr {
  constructor({ bin = findBin(), prefixArgs = [], session = 'council', baseEnv = process.env } = {}) {
    Object.assign(this, { bin, prefixArgs, session, env: cleanEnv(baseEnv) });
  }
  call(args, { timeout = 60000, noSession = false, raw = false } = {}) {
    return new Promise((resolve, reject) => {
      execFile(this.bin, [...this.prefixArgs, ...(noSession ? [] : ['--session', this.session]), ...args], { env: this.env, timeout, windowsHide: true, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        const parse = s => { try { return JSON.parse(String(s).trim().split('\n').pop()); } catch { return null; } };
        const j = parse(stdout) ?? parse(stderr);
        if (j?.error) return reject(new HerdrError(j.error.code, j.error.message));
        if (err && !j) return reject(new HerdrError('exec_failed', `${err.message} ${stderr}`.trim()));
        if (raw) return resolve(String(stdout)); // pane read 直接印畫面文字，不是 JSON
        resolve(j?.result ?? {});
      });
    });
  }
  async panes() { return (await this.call(['pane', 'list'])).panes ?? []; }
  async split(paneId, direction, { cwd, env = {} } = {}) {
    const args = ['pane', 'split', paneId, '--direction', direction];
    if (cwd) args.push('--cwd', cwd);
    for (const [k, v] of Object.entries(env)) args.push('--env', `${k}=${v}`);
    return findKey(await this.call(args), 'pane_id');
  }
  runInPane(paneId, line) { return this.call(['pane', 'run', paneId, line]); }
  async agents() { return (await this.call(['agent', 'list'])).agents ?? []; }
  async waitAgentInPane(paneId, timeoutMs = 60000, intervalMs = 1000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const a = (await this.agents()).find(x => x.pane_id === paneId);
      if (a) return a;
      if (Date.now() > end) throw new HerdrError('agent_not_detected', `${paneId} 沒有偵測到 agent`);
      await new Promise(r => setTimeout(r, intervalMs));
    }
  }
  rename(target, name) { return this.call(['agent', 'rename', target, name]); }
  async states() { return Object.fromEntries((await this.agents()).filter(a => a.name).map(a => [a.name, a.agent_status])); }
  async prompt(name, text, timeoutMs = 120000) {
    try { await this.call(['agent', 'prompt', name, text, '--wait', '--timeout', String(timeoutMs)], { timeout: timeoutMs + 10000 }); return { status: 'sent' }; }
    catch (e) { if (e instanceof HerdrError) return { status: 'error', code: e.code, message: e.message }; throw e; }
  }
  readPane(paneId, lines = 40) { return this.call(['pane', 'read', paneId, '--source', 'visible', '--lines', String(lines)], { raw: true }); }
  sendPaneKeys(paneId, keys) { return this.call(['pane', 'send-keys', paneId, ...keys]); }
  async terminalId(paneId) { return (await this.panes()).find(p => p.pane_id === paneId)?.terminal_id ?? null; }
  // 一格自己的終端機串流：stdout 每行 {"bytes":base64}，stdin 每行 JSON 指令（實測見 2026-12-15 設計文件）
  // ponytail: --takeover＝同一格多個分頁時最後連上的為準
  control(terminalId, { cols, rows }) {
    const p = spawn(this.bin, [...this.prefixArgs, '--session', this.session, 'terminal', 'session', 'control', terminalId, '--takeover', '--cols', String(cols), '--rows', String(rows)], { env: this.env, windowsHide: true });
    // ponytail: 待寫入超過 1MB 就回 false 讓呼叫端斷線，不無限排隊
    const send = o => { if (!p.stdin.writable || p.stdin.writableLength > 1 << 20) return false; p.stdin.write(JSON.stringify(o) + '\n'); return true; };
    p.on('error', () => {}); p.stdin.on('error', () => {}); p.stderr.resume();
    p.stdout.setEncoding('utf8');
    let buf = '';
    return {
      onData(cb) { p.stdout.on('data', d => { buf += d; if (buf.length > 16 << 20) { buf = ''; return; } let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const b = JSON.parse(line).bytes; if (b) cb(Buffer.from(b, 'base64')); } catch { /* 非 JSON 行略過 */ } } }); },
      onExit(cb) { p.on('close', cb); p.on('error', cb); }, // close＝stdout 讀完才算結束，最後畫面不會被截掉
      input: text => send({ type: 'terminal.input', bytes: Buffer.from(text).toString('base64') }),
      resize: (c, r) => send({ type: 'terminal.resize', cols: c, rows: r }),
      kill: () => p.kill(),
    };
  }
  sendKeys(name, ...keys) { return this.call(['agent', 'send-keys', name, ...keys]); }
  // herdr 停止後會還原版面並接續舊對話，所以要連存檔一起刪掉
  async resetSession() {
    await this.call(['session', 'stop', this.session], { noSession: true }).catch(() => {});
    await this.call(['session', 'delete', this.session], { noSession: true }).catch(() => {});
  }
}

module.exports = { Herdr, HerdrError, cleanEnv, findBin };
