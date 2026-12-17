// 協作網頁：所有 AI／使用者文字一律 textContent。每位 AI 一個自己的視窗（herdr 只在背後當引擎）。
const $ = id => document.getElementById(id);
const LABELS = { coordinator: '主持人', claude: 'Claude', codex: 'Codex', agt: 'AGT', muse: 'Muse', user: '使用者', system: '系統', all: '全體' };
const HERDR = { idle: '待命', done: '完成', working: '工作中', blocked: '需要你處理', unknown: '未偵測', gone: '程式已結束' };
const MODE = { review: '只審查', edit: '可改檔', build: '多人同時寫程式' };
const PRESS = { all: 'A 全部', mode: 'B 依模式', safe: 'C 只按安全的', off: '關閉' };
const KIND = { task: '派工', reply: '回覆', note: '公告', chair: '主席', answer: '回答', system: '系統', conclusion: '結論', press: '代按' };
const lab = s => LABELS[s] ?? s;
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v;
  for (const k of kids) e.append(k);
  return e;
}
const post = async (p, body) => {
  const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) showError(j.error ?? `錯誤 ${r.status}`);
  return j;
};
function showError(text) {
  const d = h('div', { textContent: text });
  $('errors').append(d); setTimeout(() => d.remove(), 15000);
}

// ---------- 席位視窗 ----------
// 只轉送「人真的按鍵／貼上／輸入法」產生的輸入。xterm 也會自己吐出終端機查詢的回應和滑鼠回報，
// herdr 已經回答過那些查詢，瀏覽器再送會變成多餘字元打進 CLI；用內容猜會誤殺像 Shift+F3 這種長得一樣的鍵，所以看來源：
// 判斷方式：xterm 在處理按鍵／輸入／貼上事件的當下同步送出的才算（window.event 是那個真的事件）；
// 自動回應是在收到畫面資料（WebSocket message）時產生的，window.event 不會是鍵盤事件。
// 輸入法例外：xterm 在 compositionend 之後用 setTimeout 才送出組好的字，所以 compositionend 後 100ms 內也算。
const USER_EVENTS = new Set(['keydown', 'keypress', 'input', 'paste']);
const views = new Map(); // seat -> view
let viewSession = null, maxSeat = null;

function cellSize(term) {
  const c = term._core?._renderService?.dimensions?.css?.cell; // ponytail: xterm 內部量到的格子大小
  return c?.width && c?.height ? { w: c.width, h: c.height } : { w: 8.4, h: 17 };
}
function makeTermView(seat) {
  const body = h('div', { class: 'winBody' }), note = h('div', { class: 'winNote hidden' });
  const term = new Terminal({ fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, lineHeight: 1, cursorBlink: true, theme: { background: '#0b0d12' } });
  // 備用畫面（CLI 的全螢幕介面）裡滾輪會被 xterm 轉成方向鍵，可能動到確認框的選項：先不處理滾輪
  term.attachCustomWheelEventHandler(() => term.buffer.active.type !== 'alternate');
  const v = { seat, body, note, term, ws: null, timer: null, retry: 1000, size: '', stopped: false, replaced: false, imeUntil: 0 };
  const byUser = () => { const e = window.event; return (e?.isTrusted && USER_EVENTS.has(e.type)) || performance.now() < v.imeUntil; };
  term.onData(d => {
    if (!byUser() || v.ws?.readyState !== 1) return;
    v.ws.send(JSON.stringify({ t: 'in', d, typed: true }));
  });
  v.ro = new ResizeObserver(() => { clearTimeout(v.fitTimer); v.fitTimer = setTimeout(() => fitView(v), 120); });
  body.append(note);
  term.open(body);
  v.mount = () => { // ponytail: open 要在掛上頁面「之前」；掛上後才 open 會讓 xterm 與格線互相撐大而卡死（實測）
    body.addEventListener('compositionend', e => { if (e.isTrusted) v.imeUntil = performance.now() + 100; }, true);
    v.ro.observe(body);
  };
  return v;
}
function fitView(v) {
  if (v.stopped) return;
  const box = v.body.getBoundingClientRect();
  if (box.width < 80 || box.height < 60) return; // 被藏起來（放大別格、開新協作）時不要把 CLI 縮成一小塊
  const c = cellSize(v.term);
  const cols = Math.max(20, Math.floor((box.width - 10) / c.w)), rows = Math.max(5, Math.floor((box.height - 6) / c.h));
  if (cols !== v.term.cols || rows !== v.term.rows) v.term.resize(cols, rows);
  const size = `${cols}x${rows}`;
  if (size !== v.size && v.ws?.readyState === 1) { v.size = size; v.ws.send(JSON.stringify({ t: 'resize', cols, rows })); }
}
function connectView(v) {
  if (v.ws || v.stopped || v.replaced || v.timer || !state.active || !state.terms?.includes(v.seat)) return;
  fitView(v);
  const ws = new WebSocket(`ws://${location.host}/term?seat=${v.seat}&cols=${v.term.cols}&rows=${v.term.rows}`);
  ws.binaryType = 'arraybuffer';
  v.ws = ws; v.size = `${v.term.cols}x${v.term.rows}`;
  ws.onopen = () => { v.size = ''; fitView(v); }; // 連線中改過大小的話，開通後補送
  let first = true;
  ws.onmessage = e => {
    if (typeof e.data === 'string') return showNote(v, e.data); // 伺服器的說明文字（還沒啟動、找不到…）
    if (first) { first = false; v.term.reset(); v.note.classList.add('hidden'); v.retry = 1000; }
    v.term.write(new Uint8Array(e.data));
  };
  ws.onclose = e => {
    if (v.ws !== ws) return;
    v.ws = null;
    if (v.stopped || [4000, 4002].includes(e.code)) return;
    if (e.code === 4001) { v.replaced = true; return showNote(v, '這一格正在其他分頁顯示。', '在這裡接回'); }
    if (v.note.classList.contains('hidden')) showNote(v, '連線中斷，重新連線中…');
    v.timer = setTimeout(() => { v.timer = null; connectView(v); }, v.retry); v.retry = Math.min(v.retry * 2, 15000);
  };
}
function showNote(v, text, btn) {
  v.note.replaceChildren(h('span', { textContent: text }), ...(btn ? [h('button', { textContent: btn, onclick: () => { v.note.classList.add('hidden'); v.replaced = false; v.retry = 1000; connectView(v); } })] : []));
  v.note.classList.remove('hidden');
}
function makeMuseView() {
  const body = h('div', { class: 'winBody museBody' }), text = h('pre', { class: 'museText' });
  body.append(text);
  return { seat: 'muse', body, text };
}
function dropViews() {
  for (const v of views.values()) { v.stopped = true; clearTimeout(v.timer); clearTimeout(v.fitTimer); v.ro?.disconnect(); v.ws?.close(); v.term?.dispose(); }
  views.clear(); $('grid').replaceChildren(); $('grid').classList.remove('maxed'); maxSeat = null;
}
function buildViews(s) {
  dropViews(); viewSession = s.sessionId;
  const seats = Object.keys(s.seats), cli = seats.filter(x => x !== 'muse');
  $('grid').dataset.n = cli.length;
  $('grid').style.gridTemplateRows = `repeat(${cli.length > 2 ? 2 : 1}, minmax(0, 1fr))${seats.includes('muse') ? ' 110px' : ''}`;
  for (const seat of seats) {
    const v = seat === 'muse' ? makeMuseView() : makeTermView(seat);
    v.state = h('span', { class: 'state' });
    v.takeBtn = h('button', { class: 'mini', onclick: () => post('/api/takeover', { seat, on: !state.seats[seat].takeover }) });
    v.maxBtn = h('button', { class: 'mini maxBtn', textContent: '放大', title: '只看這一格（雙擊標題也可以）', onclick: () => toggleMax(seat) });
    const head = h('div', { class: 'winHead', ondblclick: e => { if (seat !== 'muse' && e.target.tagName !== 'BUTTON') toggleMax(seat); } },
      h('span', { class: `av av-${seat}` }), h('span', { class: 'name', textContent: lab(seat) }), ...(s.branches?.[seat] ? [h('span', { class: 'branch', textContent: s.branches[seat], title: '這位 AI 自己的分支' })] : []), v.state, v.takeBtn, ...(seat === 'muse' ? [] : [v.maxBtn]));
    v.win = h('div', { class: `win seatCard ${seat === 'muse' ? 'muse' : ''}` }, head, v.body);
    v.win.dataset.seat = seat;
    if (seat === 'coordinator') v.win.classList.add('lead');
    $('grid').append(v.win);
    v.mount?.();
    views.set(seat, v);
  }
}
function toggleMax(seat) {
  maxSeat = maxSeat === seat ? null : seat;
  for (const v of views.values()) v.win.classList.toggle('max', v.seat === maxSeat);
  $('grid').classList.toggle('maxed', !!maxSeat);
  for (const btn of document.querySelectorAll('.win .maxBtn')) btn.textContent = maxSeat ? '還原' : '放大';
}
function updateViews(s) {
  if (!s.seats) return dropViews();
  if (s.sessionId !== viewSession) buildViews(s);
  const lastMuse = [...s.messages].reverse().find(m => m.from === 'muse');
  for (const [seat, x] of Object.entries(s.seats)) {
    const v = views.get(seat); if (!v) continue;
    const herdrText = seat === 'muse' && x.herdr === 'unknown' ? '擴充未連線' : HERDR[x.herdr] ?? x.herdr;
    v.state.textContent = x.takeover ? '你接管中' : `${herdrText}${x.woken ? ' · 已叫醒' : x.pending ? ' · 有待送' : ''}`;
    v.win.className = `win seatCard ${s.active ? x.herdr : ''}${x.takeover ? ' takeover' : ''}${seat === 'muse' ? ' muse' : ''}${seat === 'coordinator' ? ' lead' : ''}${seat === maxSeat ? ' max' : ''}`;
    v.takeBtn.textContent = x.takeover ? '交還' : '接管';
    v.takeBtn.title = x.takeover ? '交還給主持人' : '接管這一格，主持人暫停送訊息給它';
    v.takeBtn.disabled = !s.active;
    if (seat === 'muse') v.text.textContent = lastMuse ? lastMuse.text : '（Muse 還沒有回覆）';
    else connectView(v);
  }
}

// ---------- 狀態 ----------
let state = { active: false }, lastSeq = 0, wantNew = false, filter = '', memOpen = false;
$('filters').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  filter = b.dataset.f;
  for (const x of $('filters').children) x.classList.toggle('on', x === b);
  for (const li of $('timeline').children) li.hidden = !!filter && !filter.split(' ').includes(li.className.split(' ')[0]);
};
function render(s) {
  state = s;
  const started = !!s.seats, showSetup = !s.active && (!s.ended || wantNew);
  $('setup').classList.toggle('hidden', !showSetup || memOpen);
  $('grid').classList.toggle('hidden', showSetup || !started || memOpen);
  $('memView').classList.toggle('hidden', !memOpen);
  $('controls').classList.toggle('hidden', !s.active);
  $('chairForm').classList.toggle('hidden', !s.active);
  $('chairForm').classList.toggle('followup', !!(s.active && s.finished));
  $('chairInput').placeholder = s.active && s.finished ? '要修改或追加？直接告訴主持人，例如：校舍往北移 20 公尺' : '主席裁決／補充給主持人';
  $('phase').textContent = s.active ? (s.paused ? '暫停中' : s.finished ? '已完成（可繼續修改）' : '進行中') : s.ended === 'done' ? '已完成' : s.ended ? '已停止' : '待命';
  $('phase').className = 'pill ' + (s.active ? (s.paused ? 'paused' : 'running') : '');
  $('topic').textContent = started ? (s.task ?? '').split('\n')[0] : '';
  $('topic').title = started ? `派工 ${s.assignCount}/${s.maxAssign} · ${MODE[s.mode] ?? s.mode} · 代按 ${PRESS[s.press] ?? '—'} · ${s.cwd}\n\n${s.task}` : '';
  if (!started) { $('busy').textContent = ''; return dropViews(); }
  $('pause').classList.toggle('hidden', s.paused); $('resume').classList.toggle('hidden', !s.paused);
  updateViews(s);
  const busy = s.active ? Object.entries(s.seats).filter(([, x]) => x.herdr === 'working').map(([k]) => lab(k)) : [];
  $('busy').textContent = busy.length ? `● 工作中：${busy.join('、')}` : '';
  // 任務：未完成的可略過（成員卡住時不用等 10 分鐘）
  const TS = { queued: '待送', delivered: '進行中', late: '逾時（原任務可能還在跑）' };
  const open = s.tasks.filter(t => t.status in TS);
  $('tasks').classList.toggle('hidden', !s.active || !open.length);
  $('tasks').replaceChildren(h('div', { class: 'title', textContent: '未完成任務' }), ...open.map(t => {
    const row = h('div', { class: 'seat' }, h('span', { class: 'name', textContent: `#${t.id} ${lab(t.to)}` }), h('span', { class: 'state', textContent: `${TS[t.status]}：${t.text.slice(0, 40)}` }));
    if (t.status !== 'late') row.append(h('button', { textContent: '略過', onclick: () => post('/api/skip', { taskId: t.id }) }));
    return row;
  }));
  // 問題
  $('ask').classList.toggle('hidden', !s.question);
  if (s.question && $('askForm').dataset.qid !== String(s.question.id)) {
    $('askText').textContent = s.question.question; $('askForm').dataset.qid = s.question.id;
    $('askInput').focus();
  }
  const blocked = s.active && Object.values(s.seats).some(x => x.herdr === 'blocked');
  document.title = (s.question ? '（主持人問你）' : blocked ? '（需要處理）' : '') + 'AI Collaboration Platform';
  // 公布欄（只追加新訊息；原本在最底就跟著捲）
  const tl = $('timeline'), atBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 40;
  if (s.messages.length && s.messages[0].seq <= lastSeq && s.messages.at(-1).seq < lastSeq) { lastSeq = 0; tl.replaceChildren(); }
  for (const m of s.messages.filter(m => m.seq > lastSeq)) {
    const li = h('li', { class: `${m.kind}${m.late ? ' late' : ''}` },
      h('div', { class: 'head', textContent: `${lab(m.from)} → ${lab(m.to)}　${KIND[m.kind] ?? m.kind}${m.task_id ? ` #${m.task_id}` : ''}${m.late ? '（逾時）' : ''}　${new Date(m.ts).toLocaleTimeString()}` }),
      h('div', { class: 'body', textContent: m.text }));
    if (m.text.length > 300 || m.text.split('\n').length > 5) li.append(h('button', { class: 'more', textContent: '展開／收合', onclick: () => li.classList.toggle('open') }));
    li.hidden = !!filter && !filter.split(' ').includes(m.kind);
    tl.append(li);
    lastSeq = m.seq;
  }
  if (atBottom) tl.scrollTop = tl.scrollHeight;
  // 結論
  const c = [...s.messages].reverse().find(m => m.kind === 'conclusion');
  $('conclusion').classList.toggle('hidden', !c || wantNew);
  if (c) $('conclusionText').textContent = c.text;
}

let evWs;
function connectEvents() {
  evWs = new WebSocket(`ws://${location.host}/events`);
  evWs.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') render(m.state);
    else if (m.type === 'error') showError(m.text);
    else if (m.type === 'end' && m.status === 'stopped') showError('協作已停止。紀錄已存檔。');
  };
  evWs.onclose = () => setTimeout(connectEvents, 2000);
}
connectEvents();

// ---------- 操作 ----------
$('cwd').value = localStorage.getItem('cwd') ?? '';
$('setup').addEventListener('submit', async e => {
  e.preventDefault();
  const members = [...$('members').querySelectorAll('input:checked')].map(i => i.value);
  if (!members.length) return showError('至少選一位參與者');
  localStorage.setItem('cwd', $('cwd').value.trim());
  lastSeq = 0; wantNew = false; $('timeline').replaceChildren();
  const btn = $('setup').querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = '開場中…（多人同時寫程式要準備各自的分支）';
  try { await post('/api/start', { task: $('task').value, cwd: $('cwd').value.trim(), mode: $('mode').value, press: $('press').value, members }); }
  finally { btn.disabled = false; btn.textContent = '開始協作'; }
});
$('pause').onclick = () => post('/api/pause');
$('resume').onclick = () => post('/api/resume');
$('addAssign').onclick = () => post('/api/add-assign', { n: 6 });
$('stop').onclick = () => { if (confirm('確定停止這場協作？')) post('/api/stop'); };
$('askForm').addEventListener('submit', async e => {
  e.preventDefault();
  await post('/api/answer', { questionId: Number($('askForm').dataset.qid), text: $('askInput').value });
  $('askInput').value = '';
});
$('chairForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('chairInput').value.trim(); if (!text) return;
  await post('/api/chair', { text }); $('chairInput').value = '';
});
$('copy').onclick = () => navigator.clipboard.writeText($('conclusionText').textContent);
$('download').onclick = () => {
  const a = h('a', { href: URL.createObjectURL(new Blob([`# ${state.task ?? '協作結論'}\n\n${$('conclusionText').textContent}\n`], { type: 'text/markdown' })), download: '協作結論.md' });
  a.click(); URL.revokeObjectURL(a.href);
};
$('newSession').onclick = async () => {
  if (state.active) { if (!confirm('開新協作會結束目前這一場（之後就不能再叫主持人修改這場的結果），確定？')) return; await post('/api/stop'); }
  wantNew = true; render(state); $('task').value = ''; $('task').focus(); };
// ---------- 專案記憶 ----------
const getJson = async p => { const r = await fetch(p); return r.ok ? r.json() : null; };
const when = ts => new Date(ts).toLocaleString('zh-TW', { hour12: false });
const STATUS = { done: '完成', stopped: '中止' };
async function showProjects() {
  memOpen = true; render(state);
  $('memTitle').textContent = '專案記憶';
  const list = (await getJson('/api/projects'))?.projects ?? [];
  $('memBody').replaceChildren(list.length ? h('div', { class: 'projGrid' }, ...list.map(p =>
    h('button', { class: 'projCard', onclick: () => showProject(p.id) },
      h('div', { class: 'title', textContent: p.name }), h('div', { class: 'muted path', textContent: p.path }),
      h('div', { class: 'muted', textContent: `${p.count} 張記憶卡 · 最後一次 ${when(p.lastTs)}` }),
      h('div', { class: 'last', textContent: p.lastTopic })))) : h('p', { class: 'hint', textContent: '還沒有任何專案記憶。每一場協作結束時，主持人會為那個工作目錄留一張記憶卡。' }));
}
async function showProject(id) {
  const p = await getJson(`/api/projects/get?id=${encodeURIComponent(id)}`);
  if (!p) return showProjects();
  $('memTitle').textContent = `${p.name}　${p.path}`;
  const back = h('button', { textContent: '← 所有專案', onclick: showProjects });
  const use = h('button', { class: 'primary', textContent: '用這個專案開新協作', onclick: () => { memOpen = false; wantNew = true; $('cwd').value = p.path; $('task').value = ''; lookupMem(); render(state); $('task').focus(); } });
  $('memBody').replaceChildren(h('div', { class: 'row' }, back, use), p.cards.length ? h('ol', { class: 'memCards' }, ...[...p.cards].reverse().map(c => {
    const li = h('li', { class: `memCard ${c.status}` },
      h('div', { class: 'head' }, h('span', { class: 'pill', textContent: STATUS[c.status] ?? c.status }), h('span', { class: 'title', textContent: c.topic }),
        h('span', { class: 'muted', textContent: `${when(c.ts)} · ${MODE[c.mode] ?? c.mode} · ${(c.members ?? []).map(lab).join('、')}` }),
        h('button', { class: 'mini', textContent: '刪除', onclick: async () => { if (confirm('刪除這張記憶卡？下次開場主持人就不會看到它。')) { await post('/api/projects/delete-card', { id: p.id, cardId: c.id }); showProject(p.id); } } })),
      h('div', { class: 'body', textContent: c.memory }));
    if (c.conclusion && c.conclusion !== c.memory) li.append(h('details', {}, h('summary', { textContent: '結論' }), h('div', { class: 'body', textContent: c.conclusion })));
    return li;
  })) : h('p', { class: 'hint', textContent: '這個專案的記憶卡都刪掉了。' }));
}
$('memBtn').onclick = () => memOpen ? ($('memBack').click()) : showProjects();
$('memBack').onclick = () => { memOpen = false; render(state); };
let memTimer;
async function lookupMem() {
  const cwd = $('cwd').value.trim();
  const r = cwd ? await getJson(`/api/projects/lookup?cwd=${encodeURIComponent(cwd)}`) : null;
  $('memHint').classList.toggle('hidden', !r?.count);
  if (r?.count) $('memHint').replaceChildren(`這個專案已有 ${r.count} 張記憶卡，開始後主持人會接著之前的進度。`, h('button', { class: 'mini', type: 'button', textContent: '查看', onclick: () => showProject(r.id).then(() => { memOpen = true; render(state); }) }));
}
$('cwd').addEventListener('input', () => { clearTimeout(memTimer); memTimer = setTimeout(lookupMem, 400); });
lookupMem();

$('extBox').addEventListener('toggle', async () => {
  if (!$('extBox').open) return;
  $('extToken').value = (await (await fetch('/api/ext-token')).json()).token ?? '';
});
$('extCopy').onclick = () => navigator.clipboard.writeText($('extToken').value);
$('extReset').onclick = async () => { if (confirm('重置後要在擴充功能重新貼上新金鑰，確定？')) $('extToken').value = (await post('/api/ext-token/reset')).token ?? ''; };
