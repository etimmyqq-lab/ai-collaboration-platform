// 每場一個資料夾：events.jsonl 逐事件即時寫入（帶 seq、session_id），結束時產生 Markdown。
const fs = require('node:fs');
const path = require('node:path');

const LABELS = { coordinator: '主持人', claude: 'Claude', codex: 'Codex', agt: 'AGT', muse: 'Muse', user: '使用者', system: '系統' };
const label = id => LABELS[id] ?? id;
const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
const sanitize = t => String(t).slice(0, 30).replace(/[\\/:*?"<>|\r\n\t]/g, '_');

function readEvents(dir) {
  const f = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
}

function renderTranscript(events) {
  const time = ts => new Date(ts).toLocaleTimeString('zh-TW', { hour12: false });
  const start = events.find(e => e.type === 'start');
  const out = [`# 協作紀錄${start ? `：${String(start.task).split('\n')[0].slice(0, 60)}` : ''}`, ''];
  if (start) out.push(`- 成員：${(start.members || []).map(label).join('、')}`, `- 模式：${start.mode ?? ''}`, `- 工作目錄：${start.cwd ?? ''}`, '');
  for (const e of events) {
    if (e.type === 'message') out.push(`### [${time(e.ts)}] ${label(e.from)} → ${label(e.to)}（${e.kind}${e.task_id ? ` #${e.task_id}` : ''}）`, '', String(e.text ?? ''), '');
    else if (e.type === 'control') out.push(`> [${time(e.ts)}] ${e.action}${e.detail ? ` — ${e.detail}` : ''}`, '');
    else if (e.type === 'end') out.push('---', `結束狀態：${e.status}`);
  }
  return out.join('\n') + '\n';
}

class EventLog {
  constructor(dir, sessionId) {
    this.dir = dir; this.file = path.join(dir, 'events.jsonl'); this.sessionId = sessionId;
    this.seq = readEvents(dir).reduce((m, e) => Math.max(m, e.seq || 0), 0);
  }
  static create(root, title, sessionId) {
    let dir = path.join(root, `${stamp()}_${sanitize(title)}`);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, `${stamp()}_${sanitize(title)}_${i}`);
    fs.mkdirSync(dir, { recursive: true });
    return new EventLog(dir, sessionId);
  }
  append(type, data = {}) {
    const e = { seq: ++this.seq, session_id: this.sessionId, ts: new Date().toISOString(), type, ...data };
    fs.appendFileSync(this.file, JSON.stringify(e) + '\n');
    return e;
  }
  writeConclusion(text) { fs.writeFileSync(path.join(this.dir, 'conclusion.md'), text + '\n'); }
  finalize({ status, conclusion }) {
    this.append('end', { status });
    fs.writeFileSync(path.join(this.dir, 'transcript.md'), renderTranscript(readEvents(this.dir)));
    if (conclusion) fs.writeFileSync(path.join(this.dir, 'conclusion.md'), conclusion + '\n');
  }
}

function markInterrupted(root) {
  if (!fs.existsSync(root)) return [];
  const done = [];
  for (const name of fs.readdirSync(root)) {
    const dir = path.join(root, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const ev = readEvents(dir);
    if (ev.some(e => e.type === 'end')) continue;
    new EventLog(dir, ev[0]?.session_id).finalize({ status: 'interrupted', conclusion: null });
    done.push(dir);
  }
  return done;
}

module.exports = { EventLog, readEvents, renderTranscript, markInterrupted, label };
