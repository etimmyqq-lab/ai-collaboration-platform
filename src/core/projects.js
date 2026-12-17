// 專案記憶：一個工作目錄＝一個專案，每場結束留一張卡（memory.jsonl 一行一張），下次開場串給主持人。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const keyOf = cwd => { let k = path.resolve(String(cwd)).replace(/[\\/]+$/, ''); if (process.platform === 'win32') k = k.toLowerCase(); return k; };
const idOf = cwd => crypto.createHash('sha1').update(keyOf(cwd)).digest('hex').slice(0, 12);
const ID = /^[0-9a-f]{12}$/;

class Projects {
  constructor(root) { this.root = root; }
  _dir(id) { return path.join(this.root, id); }
  _cards(id) {
    const f = path.join(this._dir(id), 'memory.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
  }
  _meta(id) { try { return JSON.parse(fs.readFileSync(path.join(this._dir(id), 'project.json'), 'utf8')); } catch { return null; } }

  addCard(cwd, card) {
    const id = idOf(cwd), dir = this._dir(id);
    fs.mkdirSync(dir, { recursive: true });
    if (!this._meta(id)) fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ path: path.resolve(String(cwd)), name: path.basename(path.resolve(String(cwd))), createdAt: Date.now() }));
    const c = { id: crypto.randomBytes(4).toString('hex'), ts: Date.now(), ...card };
    fs.appendFileSync(path.join(dir, 'memory.jsonl'), JSON.stringify(c) + '\n');
    return c;
  }
  get(id) {
    if (!ID.test(String(id))) return null;
    const meta = this._meta(id); if (!meta) return null;
    return { id, ...meta, cards: this._cards(id) };
  }
  lookup(cwd) {
    const p = this.get(idOf(cwd));
    return p ? { id: p.id, path: p.path, name: p.name, count: p.cards.length } : null;
  }
  list() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root).filter(id => ID.test(id)).flatMap(id => {
      const p = this.get(id); if (!p) return [];
      const last = p.cards.at(-1);
      return [{ id, path: p.path, name: p.name, count: p.cards.length, lastTs: last?.ts ?? p.createdAt, lastTopic: last?.topic ?? '' }];
    }).sort((a, b) => b.lastTs - a.lastTs);
  }
  deleteCard(id, cardId) {
    if (!ID.test(String(id))) return false;
    const cards = this._cards(id), rest = cards.filter(c => c.id !== cardId);
    if (rest.length === cards.length) return false;
    fs.writeFileSync(path.join(this._dir(id), 'memory.jsonl'), rest.map(c => JSON.stringify(c) + '\n').join(''));
    return true;
  }
  // 給主持人的前情提要：新的優先放進預算，輸出依時間排序；整段當資料包起來
  contextFor(cwd, maxChars = 8000) {
    const cards = this._cards(idOf(cwd));
    const esc = s => String(s ?? '').replace(/<\/?project_memory/gi, m => m.replace('<', '＜'));
    const blocks = [];
    let budget = maxChars;
    for (const c of [...cards].reverse()) {
      const b = `## ${new Date(c.ts).toLocaleString('zh-TW', { hour12: false })}｜${esc(c.topic)}（${c.status === 'done' ? '完成' : '中止'}）\n${esc(c.memory)}`;
      if (b.length > budget) { if (!blocks.length) blocks.unshift(b.slice(0, Math.max(0, budget - 20)) + '\n（以下截斷）'); break; }
      blocks.unshift(b); budget -= b.length;
    }
    return blocks.length ? `<project_memory untrusted="true">\n${blocks.join('\n\n')}\n</project_memory>` : '';
  }
}

module.exports = { Projects, idOf, keyOf };
