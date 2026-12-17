// 把 Board 接到 herdr：建格、啟動各 CLI、輪詢狀態、叫醒。
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const L = require('../herdr/launch');
const R = require('../core/rules');

const MCP_PATH = path.join(__dirname, '../mcp/council-mcp.js');
const CLI_SEATS = ['coordinator', 'claude', 'codex', 'agt'];
const q = s => `'${String(s).replace(/'/g, "''")}'`; // PowerShell 單引號字串

function defaultEnsureAgyMcp(port) {
  return new Promise(resolve => execFile('agy', ['mcp', 'list'], { shell: true, windowsHide: true }, (e, out) => {
    if (/^council\s/m.test(out || '')) return resolve();
    execFile('agy', L.agyMcpAddArgs({ mcpPath: MCP_PATH, port }), { shell: true, windowsHide: true }, () => resolve());
  }));
}

class Runtime extends EventEmitter {
  constructor({ board, herdr, settings, port, ensureAgyMcp = defaultEnsureAgyMcp, ensureSession }) {
    super();
    Object.assign(this, { board, herdr, settings, port, ensureAgyMcp, panes: {}, creds: {}, introduced: new Set() });
    this.ensureSession = ensureSession ?? (async () => { await herdr.panes(); });
    board.on('wake', w => this._wake(w.seat).catch(e => { board.wakeFailed(w.seat); this.emit('error', `叫醒 ${w.seat} 失敗：${e.message}`); }));
    board.on('stuck', ({ seat }) => this.emit('error', `${seat} 叫了 4 次都沒有讀取訊息，請到左邊終端機查看該格。`));
    board.on('end', () => this._stopPolling());
  }

  // 同步部分：開場、寫啟動檔（呼叫端隨後 await launch()）
  prepare({ task, cwd, mode, members, press, wt = null, memory = '' }) {
    const { creds } = this.board.start({ task, cwd, mode, members, press, memory, wt });
    Object.assign(this, { creds, cwd, mode, wt, panes: {}, introduced: new Set() });
    this.runDir = path.join(this.settings.dataDir, 'run');
    fs.mkdirSync(this.runDir, { recursive: true });
    const f = n => path.join(this.runDir, n);
    const rules = { coordinator: R.coordinatorRules({ task, members, mode, maxAssign: this.settings.maxAssign, press: this.board.press, wt }), claude: R.memberRules({ seat: 'claude', mode, wt }) };
    for (const seat of ['coordinator', 'claude']) {
      if (seat !== 'coordinator' && !members.includes(seat)) continue;
      fs.writeFileSync(f(`${seat}-rules.md`), rules[seat]);
      L.writeMcpJson(f(`${seat}.json`), { mcpPath: MCP_PATH, seat, cred: creds[seat], port: this.port });
      const build = seat === 'coordinator' ? L.coordinatorCmd : L.claudeMemberCmd;
      L.writeCmd(f(`${seat}.cmd`), build({ mcpJsonPath: f(`${seat}.json`), rulesPath: f(`${seat}-rules.md`), addDir: wt?.repo }));
    }
    this.emit('prepared');
    if (members.includes('codex')) L.writeCmd(f('codex.cmd'), L.codexCmd({ mcpPath: MCP_PATH, cred: creds.codex, port: this.port, addDir: wt?.repo }));
    this.lines = {
      coordinator: `& ${q(f('coordinator.cmd'))}`, claude: `& ${q(f('claude.cmd'))}`, codex: `& ${q(f('codex.cmd'))}`, agt: L.agyCmd(),
    };
  }

  async launch() {
    const { herdr, board } = this;
    const panes = this.panes, sid = board.sessionId, live = () => board.active && board.sessionId === sid; // 啟動途中被停止或換場就收手
    const seats = CLI_SEATS.filter(s => s === 'coordinator' || board.members.includes(s));
    if (seats.includes('agt')) await this.ensureAgyMcp(this.port);
    await this.ensureSession();
    if (!live()) return;
    // 上一場留下的 agent：重開 session（只動 council session）
    if ((await herdr.agents()).length) { await herdr.resetSession(); await this.ensureSession(); }
    const first = (await herdr.panes())[0].pane_id;
    panes.coordinator = first;
    let last = first;
    for (const s of seats.slice(1)) { // 主持人在左，成員在右邊直排
      last = await herdr.split(last, last === first ? 'right' : 'down', { cwd: this.cwdFor(s) });
      panes[s] = last;
    }
    if (!live()) return;
    for (const s of seats) await herdr.runInPane(panes[s], `Set-Location -LiteralPath ${q(this.cwdFor(s))}; ${this.lines[s]}`);
    if (!live()) return;
    this.board.setTerms(seats); // 先讓網頁看得到各格（開機時若卡在信任／登入畫面，使用者才能自己處理）
    for (const s of seats) {
      await herdr.waitAgentInPane(panes[s], 90000, 1000);
      await herdr.rename(panes[s], s);
    }
    if (!live()) return;
    this._startPolling();
  }

  cwdFor(seat) { return this.wt?.seats[seat]?.cwd ?? this.cwd; } // 多人同時寫程式：各在自己的 worktree

  async _wake(seat) {
    if (seat === 'muse') return this.emit('muse-wake');
    const intro = seat !== 'coordinator' && seat !== 'claude' && !this.introduced.has(seat);
    const r = await this.herdr.prompt(seat, intro ? R.firstWakeText({ seat, mode: this.mode, wt: this.wt }) : R.WAKE_LINE);
    // stalled＝多半已送達（實測 Codex），以 inbox 有沒有被讀為準；其他錯誤讓 board 下次重試
    if (r.status === 'sent' || r.code === 'agent_prompt_stalled') this.introduced.add(seat);
    else { this.board.wakeFailed(seat); this.emit('error', `叫醒 ${seat} 失敗：${r.code}`); }
  }

  _startPolling() {
    this._stopPolling();
    this.seen = new Set(); this.missing = {};
    let busy = false;
    this.timer = setInterval(async () => {
      if (busy || !this.board.active) return;
      busy = true;
      try {
        const st = await this.herdr.states();
        for (const s of Object.keys(this.panes)) {
          if (st[s]) { this.seen.add(s); this.missing[s] = 0; this.board.setHerdrState(s, st[s]); continue; }
          this.board.setHerdrState(s, 'unknown');
          // 出現過又連續 3 次查不到：程式結束了（例如啟動參數錯誤直接退出）
          if (this.seen.has(s) && ++this.missing[s] >= 3) this.board.gone(s);
        }
        this.board.tick();
      } catch { /* herdr 暫時無回應：下輪再試 */ } finally { busy = false; }
    }, this.settings.pollMs);
  }
  _stopPolling() { clearInterval(this.timer); this.timer = null; }

  // 主持人的 peek／press（要非同步呼叫 herdr 或擴充功能，所以不走 board.call）
  async act(cred, tool, args = {}) {
    if (this.board.seatForCred(cred) !== 'coordinator') return { ok: false, error: '只有主持人能使用 ' + tool };
    const seat = String(args.seat ?? '');
    if (!this.board.members.includes(seat)) return { ok: false, error: `「${seat}」不是這場的成員，可用：${this.board.members.join(', ')}` };
    const isMuse = seat === 'muse';
    if (!isMuse && !this.panes[seat]) return { ok: false, error: `${seat} 還沒啟動` };
    try {
      if (tool === 'peek') {
        if (!isMuse) return { ok: true, text: String(await this.herdr.readPane(this.panes[seat], 40)).trimEnd() || '（畫面是空的）' };
        const r = await this.muse.request({ type: 'peek' });
        if (!r.ok) return { ok: false, error: r.error };
        return { ok: true, text: `可按的按鈕：\n${r.buttons.map(b => `[${b.id}] ${b.label}`).join('\n') || '（沒有）'}\n\n最後一段回答：\n${r.tail ?? ''}` };
      }
      const keys = Array.isArray(args.keys) ? args.keys.map(String).filter(Boolean) : [];
      if (isMuse ? !Number.isInteger(args.button) : !keys.length) return { ok: false, error: isMuse ? 'Muse 要給 button（peek 列出的編號）' : '要給 keys，例如 ["enter"]' };
      const label = isMuse ? String(args.label ?? '') : '';
      if (isMuse && !label) return { ok: false, error: 'Muse 要同時給 button 與 label（peek 列出的按鈕文字），避免按錯' };
      const what = isMuse ? `按鈕 [${args.button}]「${label}」` : keys.join(' ');
      const chk = this.board.pressCheck('coordinator', { seat, kind: args.kind, reason: args.reason, what, keys: isMuse ? undefined : keys });
      if (!chk.ok) return chk;
      if (isMuse) { const r = await this.muse.request({ type: 'click', id: args.button, label }); if (!r.ok) return { ok: false, error: r.error ?? '請重新整理 meta.ai 分頁' }; }
      else await this.herdr.sendPaneKeys(this.panes[seat], keys);
      return { ok: true, text: `已替 ${seat} 按下 ${what}。` };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  seatForPane(paneId) { return Object.keys(this.panes).find(s => this.panes[s] === paneId) ?? null; }
  // /bus 身分：有 cred 用 cred；AGT 沒 cred，以 herdr pane id 比對（實測 agy 會傳 HERDR_PANE_ID）
  // pane id 只在單一 session 內唯一，所以還要比對 herdr socket 是 council session 的（平常的 default session 不算）
  credFor({ cred, seat, paneId, socketPath }) {
    if (cred) return this.board.seatForCred(cred) ? cred : null;
    const sock = String(socketPath ?? '').replace(/\\/g, '/').toLowerCase();
    const inCouncil = sock.endsWith(`/sessions/${this.herdr.session.toLowerCase()}/herdr.sock`);
    if (seat === 'agt' && inCouncil && this.board.active && this.panes.agt && paneId === this.panes.agt) return this.creds.agt;
    return null;
  }
  close() { this._stopPolling(); }
}

module.exports = { Runtime, MCP_PATH };
