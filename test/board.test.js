const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Board } = require('../src/core/board');
const { DEFAULTS } = require('../src/core/settings');
const { readEvents } = require('../src/core/eventlog');
const R = require('../src/core/rules');

function setup({ members = ['claude', 'codex', 'agt'], mode = 'review', settings = {} } = {}) {
  let t = 1000;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-board-'));
  const b = new Board({ settings: { ...DEFAULTS, ...settings }, root, now: () => t });
  const wakes = [], asks = [], ends = [], finishes = [];
  b.on('wake', w => wakes.push(w.seat)); b.on('ask', a => asks.push(a)); b.on('end', e => ends.push(e)); b.on('finish', f => finishes.push(f));
  const { creds } = b.start({ task: '審查 board.js', cwd: 'D:\\x', mode, members });
  const idle = (...seats) => { for (const s of seats) b.setHerdrState(s, 'idle'); };
  const call = (seat, tool, args = {}) => b.call(creds[seat], tool, args);
  return { b, creds, wakes, asks, ends, finishes, idle, call, adv: ms => { t += ms; b.tick(); } };
}
const assignAll = (x, list) => x.call('coordinator', 'assign', { tasks: list.map(to => ({ to, task: `請審 ${to}` })) });

test('start wakes coordinator once; first wake flagged; inbox carries task not rules', () => {
  const x = setup(); const firsts = []; x.b.on('wake', w => firsts.push(w.first));
  assert.deepEqual(x.wakes, []); // herdr 狀態未知前不叫醒
  x.idle('coordinator'); x.idle('coordinator');
  assert.deepEqual(x.wakes, ['coordinator']); assert.deepEqual(firsts, [true]);
  const first = x.call('coordinator', 'inbox');
  assert.equal(first.ok, true); assert.match(first.text, /審查 board\.js/); assert.doesNotMatch(first.text, /你是這場協作的主持人/);
  x.b.chair('補充'); x.idle('coordinator'); assert.deepEqual(firsts, [true, false]);
});
test('assign creates one wave and wakes each member only when herdr state idle', () => {
  const x = setup(); x.idle('coordinator'); x.call('coordinator', 'inbox');
  const r = assignAll(x, ['claude', 'codex']);
  assert.equal(r.ok, true, r.error);
  x.b.setHerdrState('claude', 'blocked'); x.b.setHerdrState('codex', 'unknown');
  assert.ok(!x.wakes.includes('claude') && !x.wakes.includes('codex'));
  x.idle('claude', 'codex');
  assert.deepEqual(x.wakes.filter(w => w !== 'coordinator').sort(), ['claude', 'codex']);
  assert.equal(new Set(x.b.snapshot().tasks.map(t => t.wave)).size, 1);
});
test('member inbox returns task with ref messages wrapped untrusted and capped at refMaxChars', () => {
  const x = setup({ settings: { refMaxChars: 50 } }); x.idle('coordinator', 'claude', 'codex'); x.call('coordinator', 'inbox');
  const p = x.call('coordinator', 'post', { text: '參考資料'.repeat(40) });
  const seq = p.seq;
  x.call('coordinator', 'assign', { tasks: [{ to: 'codex', task: '依參考審查', ref_ids: [seq] }] });
  const t = x.call('codex', 'inbox').text;
  assert.match(t, /依參考審查/); assert.match(t, /untrusted="true"/); assert.match(t, /截斷/);
});
test('reply without task_id works when exactly one pending; wrong id lists pending ids; duplicate reply idempotent', () => {
  const x = setup(); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  x.call('coordinator', 'assign', { tasks: [{ to: 'codex', task: 'A' }, { to: 'codex', task: 'B' }] });
  x.call('codex', 'inbox');
  const ids = x.b.snapshot().tasks.map(t => t.id);
  const amb = x.call('codex', 'reply', { text: 'x' });
  assert.equal(amb.ok, false); assert.match(amb.error, new RegExp(String(ids[0])));
  const wrong = x.call('codex', 'reply', { text: 'x', task_id: 999 });
  assert.equal(wrong.ok, false); assert.match(wrong.error, new RegExp(`${ids[0]}.*${ids[1]}`));
  assert.equal(x.call('codex', 'reply', { text: 'A完成', task_id: ids[0] }).ok, true);
  assert.equal(x.call('codex', 'reply', { text: 'B完成' }).ok, true); // 只剩一筆
  const dup = x.call('codex', 'reply', { text: 'again', task_id: ids[0] });
  assert.equal(dup.ok, true); assert.match(dup.text, /已收過/);
});
test('wave released to coordinator only after all replies', () => {
  const x = setup(); x.idle('coordinator', 'claude', 'codex'); x.call('coordinator', 'inbox');
  assignAll(x, ['claude', 'codex']); x.wakes.length = 0;
  x.call('claude', 'inbox'); x.call('claude', 'reply', { text: 'Claude 意見' });
  x.idle('coordinator');
  assert.ok(!x.wakes.includes('coordinator'));
  x.call('codex', 'inbox'); x.call('codex', 'reply', { text: 'Codex 意見' });
  x.idle('coordinator');
  assert.deepEqual(x.wakes.filter(w => w === 'coordinator'), ['coordinator']);
  const t = x.call('coordinator', 'inbox').text;
  assert.match(t, /Claude 意見/); assert.match(t, /Codex 意見/); assert.match(t, /untrusted="true"/);
});
test('timeout marks task late and releases wave', () => {
  const x = setup(); x.idle('coordinator', 'claude', 'codex'); x.call('coordinator', 'inbox');
  assignAll(x, ['claude', 'codex']);
  x.call('claude', 'inbox'); x.call('claude', 'reply', { text: 'ok' }); x.call('codex', 'inbox');
  x.adv(600001); x.idle('coordinator');
  const t = x.call('coordinator', 'inbox').text;
  assert.match(t, /逾時/); assert.equal(x.b.snapshot().tasks.find(k => k.to === 'codex').status, 'late');
});
test('late reply after wave released is recorded but not re-delivered', () => {
  const x = setup(); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  assignAll(x, ['codex']); x.call('codex', 'inbox');
  x.adv(600001); x.idle('coordinator'); x.call('coordinator', 'inbox'); x.wakes.length = 0;
  const r = x.call('codex', 'reply', { text: '遲到的意見' });
  assert.equal(r.ok, true); assert.match(r.text, /逾時/);
  x.idle('coordinator');
  assert.ok(!x.wakes.includes('coordinator'));
  assert.match(x.call('coordinator', 'inbox').text, /逾時後補交[\s\S]*遲到的意見/); // 不叫醒，但下次讀取時附上
  assert.ok(x.b.snapshot().messages.some(m => m.kind === 'reply' && m.late && /遲到/.test(m.text)));
});
test('cap blocks assign but allows finish, inbox, ask_user', () => {
  const x = setup({ settings: { maxAssign: 2 } }); x.idle('coordinator'); x.call('coordinator', 'inbox');
  assert.equal(assignAll(x, ['claude', 'codex']).ok, true);
  const over = assignAll(x, ['agt']);
  assert.equal(over.ok, false); assert.match(over.error, /上限/);
  assert.equal(x.call('coordinator', 'inbox').ok, true);
  assert.equal(x.call('coordinator', 'ask_user', { question: '要加嗎？' }).ok, true);
  x.b.addAssign(6);
  assert.equal(assignAll(x, ['agt']).ok, true);
  assert.equal(x.call('coordinator', 'finish', { conclusion: '完' }).ok, true);
});
test('ask_user holds member replies until answer', () => {
  const x = setup(); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  assignAll(x, ['codex']);
  x.call('coordinator', 'ask_user', { question: '用哪個資料庫？' });
  assert.equal(x.asks.length, 1);
  x.call('codex', 'inbox'); x.call('codex', 'reply', { text: '審完' }); x.wakes.length = 0;
  x.idle('coordinator');
  assert.ok(!x.wakes.includes('coordinator'));
  x.b.answer(x.asks[0].questionId, 'PostgreSQL'); x.idle('coordinator');
  assert.deepEqual(x.wakes, ['coordinator']);
  const t = x.call('coordinator', 'inbox').text;
  assert.match(t, /PostgreSQL/); assert.match(t, /審完/);
});
test('member credential cannot assign or finish', () => {
  const x = setup();
  assert.equal(x.call('codex', 'assign', { tasks: [{ to: 'claude', task: 'x' }] }).ok, false);
  assert.equal(x.call('codex', 'finish', { conclusion: 'x' }).ok, false);
  assert.equal(x.b.call('bogus', 'inbox').ok, false);
  assert.equal(x.b.seatForCred(x.creds.codex), 'codex'); assert.equal(x.b.seatForCred('bogus'), null);
});
test('assign to non-member is rejected', () => {
  const x = setup({ members: ['codex'] });
  const r = x.call('coordinator', 'assign', { tasks: [{ to: 'muse', task: 'x' }] });
  assert.equal(r.ok, false); assert.match(r.error, /muse/);
});
test('credentials revoked on end', () => {
  const x = setup();
  x.call('coordinator', 'finish', { conclusion: '結論' }); x.b.stop();
  assert.equal(x.ends[0].status, 'done'); assert.equal(x.ends[0].conclusion, '結論');
  for (const s of ['coordinator', 'codex']) assert.equal(x.call(s, 'inbox').ok, false);
  assert.equal(x.b.seatForCred(x.creds.codex), null);
});
test('pause suppresses wakes and resume flushes them', () => {
  const x = setup(); x.b.pause(); x.idle('coordinator');
  assert.deepEqual(x.wakes, []);
  x.b.resume(); assert.deepEqual(x.wakes, ['coordinator']);
});
test('takeover hold delays wake', () => {
  const x = setup(); x.b.userTyped('coordinator'); x.idle('coordinator');
  assert.deepEqual(x.wakes, []);
  x.adv(5001); assert.deepEqual(x.wakes, ['coordinator']);
  const y = setup(); y.b.takeover('coordinator', true); y.idle('coordinator'); y.adv(10000);
  assert.deepEqual(y.wakes, []);
  y.b.takeover('coordinator', false); assert.deepEqual(y.wakes, ['coordinator']);
});
test('wake not repeated until seat reads inbox; wakeFailed allows retry', () => {
  const x = setup(); x.idle('coordinator'); x.idle('coordinator'); x.adv(1000);
  assert.deepEqual(x.wakes, ['coordinator']);
  x.b.wakeFailed('coordinator'); x.idle('coordinator');
  assert.deepEqual(x.wakes, ['coordinator', 'coordinator']);
});
test('finish keeps the session open so the user can ask for changes; coordinator is woken by a follow-up', () => {
  const x = setup(); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  assert.equal(x.call('coordinator', 'finish', { conclusion: 'C1', memory: 'M1' }).ok, true);
  assert.equal(x.b.active, true); assert.equal(x.ends.length, 0);
  assert.equal(x.finishes.length, 1); assert.equal(x.finishes[0].memory, 'M1');
  assert.equal(x.b.snapshot().finished, true);
  assert.ok(fs.existsSync(path.join(x.b.log.dir, 'conclusion.md')));
  x.wakes.length = 0; x.b.chair('校舍位置往北移'); x.idle('coordinator');
  assert.deepEqual(x.wakes, ['coordinator']); assert.equal(x.b.snapshot().finished, false);
  assert.match(x.call('coordinator', 'inbox').text, /往北移/);
  assert.equal(assignAll(x, ['codex']).ok, true);
  x.call('coordinator', 'finish', { conclusion: 'C2', memory: 'M2' });
  assert.equal(x.finishes.length, 2);
  x.b.stop(); assert.equal(x.ends[0].status, 'done'); assert.equal(x.ends[0].memory, null, 'nothing new after the last finish');
  assert.equal(readEvents(x.b.log.dir).at(-1).status, 'done');
});
test('stop gives status stopped', () => {
  const y = setup(); y.b.stop();
  assert.equal(y.ends[0].status, 'stopped'); assert.equal(readEvents(y.b.log.dir).at(-1).status, 'stopped');
});
test('chair note reaches coordinator inbox', () => {
  const x = setup(); x.idle('coordinator'); x.call('coordinator', 'inbox'); x.wakes.length = 0;
  x.b.chair('請優先看安全'); x.idle('coordinator');
  assert.deepEqual(x.wakes, ['coordinator']); assert.match(x.call('coordinator', 'inbox').text, /請優先看安全/);
});
test('edit mode coordinator rules contain single-writer rule', () => {
  assert.match(R.coordinatorRules({ task: 't', members: ['codex'], mode: 'edit', maxAssign: 12 }), /同一時間只派一位改檔/);
  assert.doesNotMatch(R.coordinatorRules({ task: 't', members: ['codex'], mode: 'review', maxAssign: 12 }), /同一時間只派一位改檔/);
});
test('woken seat that never reads inbox is re-woken after wakeRetryMs, at most 3 times', () => {
  const x = setup({ settings: { wakeRetryMs: 30000 } }); const stuck = []; x.b.on('stuck', s => stuck.push(s.seat));
  x.idle('coordinator'); assert.deepEqual(x.wakes, ['coordinator']);
  x.adv(29000); assert.equal(x.wakes.length, 1);
  x.adv(1001); assert.equal(x.wakes.length, 2);
  x.adv(30001); x.adv(30001); assert.equal(x.wakes.length, 4);
  x.adv(30001); assert.equal(x.wakes.length, 4); assert.deepEqual(stuck, ['coordinator']);
  x.call('coordinator', 'inbox'); x.b.chair('再來'); assert.equal(x.wakes.length, 5); // 讀過 inbox 就重新計數
});
test('busy seat is not re-woken', () => {
  const x = setup({ settings: { wakeRetryMs: 30000 } });
  x.idle('coordinator'); x.b.setHerdrState('coordinator', 'working'); x.adv(60000);
  assert.equal(x.wakes.length, 1);
});

// ---- 最終審查修正 ----
test('undelivered task never times out; timer starts at delivery and excludes pause', () => {
  const x = setup(); x.idle('coordinator'); x.call('coordinator', 'inbox');
  assignAll(x, ['claude']);
  x.b.setHerdrState('claude', 'blocked'); x.adv(700000);
  assert.equal(x.b.snapshot().tasks[0].status, 'queued');
  x.idle('claude'); x.call('claude', 'inbox');
  x.b.pause(); x.adv(700000); x.b.resume(); x.adv(1000);
  assert.equal(x.b.snapshot().tasks[0].status, 'delivered');
  x.adv(600001); assert.equal(x.b.snapshot().tasks[0].status, 'late');
});
test('reply without task_id ignores unread queued tasks and never falls back to replied', () => {
  const x = setup(); x.idle('coordinator', 'claude'); x.call('coordinator', 'inbox');
  assignAll(x, ['claude']); x.call('claude', 'inbox'); x.adv(600001);
  x.call('coordinator', 'inbox');
  assignAll(x, ['claude']); // #2 尚未讀
  const r = x.call('claude', 'reply', { text: 't1 的答案' });
  assert.equal(r.ok, true); assert.match(r.text, /#1/);
  assert.equal(x.b.snapshot().tasks[1].status, 'queued');
  x.call('claude', 'inbox'); x.call('claude', 'reply', { text: 't2', task_id: 2 });
  const r2 = x.call('claude', 'reply', { text: '又一則' });
  assert.equal(r2.ok, false); assert.match(r2.error, /task_id/);
});
test('assign validates every item before creating anything', () => {
  const x = setup(); x.idle('coordinator'); x.call('coordinator', 'inbox');
  const r = x.call('coordinator', 'assign', { tasks: [{ to: 'claude', task: 'a' }, { to: 'codex', task: 'b', ref_ids: '3' }] });
  assert.equal(r.ok, false); assert.match(r.error, /ref_ids/);
  const r2 = x.call('coordinator', 'assign', { tasks: [{ to: 'claude', task: 'a', ref_ids: [999] }] });
  assert.equal(r2.ok, false); assert.match(r2.error, /999/);
  const s = x.b.snapshot(); assert.equal(s.tasks.length, 0); assert.equal(s.assignCount, 0);
});
test('late reply before release appears in wave; after release rides along without waking', () => {
  const x = setup(); x.idle('coordinator', 'claude', 'codex'); x.call('coordinator', 'inbox');
  assignAll(x, ['claude', 'codex']); x.call('claude', 'inbox'); x.call('codex', 'inbox');
  x.adv(500000); x.call('codex', 'inbox');
  x.b.tasks.find(t => t.to === 'codex').deliveredAt = x.b.now(); // codex 還沒逾時
  x.adv(100001); // claude 逾時
  x.call('claude', 'reply', { text: 'CLAUDE LATE' }); x.call('codex', 'reply', { text: 'CODEX' });
  x.idle('coordinator'); const w = x.call('coordinator', 'inbox').text;
  assert.match(w, /CLAUDE LATE/); assert.match(w, /補交/);
  // 波次放行後的補交：不叫醒，下次讀 inbox 附上
  assignAll(x, ['claude']); x.call('claude', 'inbox'); x.adv(600001); x.idle('coordinator'); x.call('coordinator', 'inbox'); x.wakes.length = 0;
  x.call('claude', 'reply', { text: 'VERY LATE' }); x.idle('coordinator');
  assert.deepEqual(x.wakes, []);
  x.b.chair('繼續'); x.idle('coordinator');
  assert.match(x.call('coordinator', 'inbox').text, /VERY LATE/);
});
test('every board message emits a state update', () => {
  const x = setup(); let n = 0; x.b.on('state', () => n++);
  x.call('coordinator', 'post', { text: '公告' });
  assert.ok(n >= 1);
});

// ---------- 主持人代按 ----------
test('pressCheck follows the chosen level', () => {
  const mk = (press, mode) => { const x = setup({ mode }); x.b.press = press; return x; };
  const ok = (x, kind) => x.b.pressCheck('coordinator', { seat: 'claude', kind, reason: 'r', what: 'enter' }).ok;
  let x = mk('safe', 'edit');
  assert.equal(ok(x, 'council_tool'), true); assert.equal(ok(x, 'skip_update'), true); assert.equal(ok(x, 'read'), false);
  x = mk('mode', 'review');
  assert.equal(ok(x, 'tool_permission'), true); assert.equal(ok(x, 'write'), false); assert.equal(ok(x, 'exec'), false);
  x = mk('mode', 'edit'); assert.equal(ok(x, 'exec'), true);
  x = mk('all', 'review'); assert.equal(ok(x, 'other'), true);
  x = mk('off', 'edit'); assert.equal(ok(x, 'council_tool'), false);
});
test('start stores press level, default mode', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-board-'));
  const b = new Board({ settings: DEFAULTS, root });
  b.start({ task: 't', cwd: 'x', members: ['claude'] }); assert.equal(b.press, 'mode'); b.stop();
  b.start({ task: 't', cwd: 'x', members: ['claude'], press: 'all' }); assert.equal(b.press, 'all');
  assert.equal(b.snapshot().press, 'all');
});
test('allowed press is logged on the board; refusal tells to ask_user; bad input rejected', () => {
  const x = setup({ mode: 'review' });
  const r = x.b.pressCheck('coordinator', { seat: 'codex', kind: 'council_tool', reason: '允許 inbox', what: '按鍵 enter' });
  assert.equal(r.ok, true);
  const m = x.b.messages.at(-1); assert.equal(m.kind, 'press'); assert.match(m.text, /codex|Codex/); assert.match(m.text, /允許 inbox/);
  const no = x.b.pressCheck('coordinator', { seat: 'codex', kind: 'exec', reason: 'x', what: 'y' });
  assert.equal(no.ok, false); assert.match(no.error, /ask_user/);
  assert.equal(x.b.pressCheck('coordinator', { seat: 'nobody', kind: 'read', reason: 'x', what: 'y' }).ok, false);
  assert.equal(x.b.pressCheck('coordinator', { seat: 'codex', kind: 'weird', reason: 'x', what: 'y' }).ok, false);
  assert.equal(x.b.pressCheck('claude', { seat: 'codex', kind: 'read', reason: 'x', what: 'y' }).ok, false);
});
test('press refused on a seat the user took over', () => {
  const x = setup({ mode: 'edit' }); x.b.takeover('claude', true);
  const r = x.b.pressCheck('coordinator', { seat: 'claude', kind: 'read', reason: 'x', what: 'y' });
  assert.equal(r.ok, false); assert.match(r.error, /接手/);
});
test('member turning blocked notifies and wakes coordinator once per block', () => {
  const x = setup(); x.idle('coordinator'); x.call('coordinator', 'inbox'); x.wakes.length = 0;
  x.idle('claude'); x.b.setHerdrState('claude', 'blocked'); x.b.setHerdrState('claude', 'blocked');
  assert.deepEqual(x.wakes, ['coordinator']);
  const r = x.call('coordinator', 'inbox'); assert.match(r.text, /確認畫面/); assert.match(r.text, /peek/);
  assert.equal((r.text.match(/確認畫面/g) || []).length, 1);
});
test('blocked does not notify when press is off', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-board-'));
  const b = new Board({ settings: DEFAULTS, root }); const wakes = []; b.on('wake', w => wakes.push(w.seat));
  const { creds } = b.start({ task: 't', cwd: 'x', members: ['claude'], press: 'off' });
  b.setHerdrState('coordinator', 'idle'); b.call(creds.coordinator, 'inbox'); wakes.length = 0;
  b.setHerdrState('claude', 'blocked'); assert.deepEqual(wakes, []);
});
test('coordinator rules explain peek/press and the level', () => {
  const t = R.coordinatorRules({ task: 't', members: ['claude'], mode: 'review', maxAssign: 12, press: 'safe' });
  assert.match(t, /peek/); assert.match(t, /press/); assert.match(t, /council_tool/);
  assert.doesNotMatch(R.coordinatorRules({ task: 't', members: ['claude'], mode: 'review', maxAssign: 12, press: 'off' }), /press：/);
});
test('press on a CLI seat only while it is blocked, with dialog keys only', () => {
  const x = setup({ mode: 'edit' });
  const chk = (keys, st = 'blocked') => { x.b.setHerdrState('claude', st); return x.b.pressCheck('coordinator', { seat: 'claude', kind: 'read', reason: 'r', what: 'k', keys }); };
  assert.equal(chk(['enter'], 'idle').ok, false);
  assert.match(chk(['enter'], 'idle').error, /確認畫面/);
  assert.equal(chk(['down', 'enter']).ok, true);
  assert.equal(chk(['1']).ok, true);
  assert.equal(chk(['r', 'm', ' ', 'enter']).ok, false);
  assert.equal(chk(['down', 'down', 'down', 'down', 'enter']).ok, false);
});
test('muse error is reported as an error, not a confirm screen; no notify for taken-over seat', () => {
  const x = setup({ members: ['claude', 'muse'] }); x.idle('coordinator'); x.call('coordinator', 'inbox');
  x.b.setHerdrState('muse', 'blocked');
  const r = x.call('coordinator', 'inbox'); assert.doesNotMatch(r.text, /peek/); assert.match(r.text, /ask_user/);
  x.b.takeover('claude', true); x.wakes.length = 0;
  x.b.setHerdrState('claude', 'blocked'); assert.deepEqual(x.wakes, []);
});
test('no press while the user is typing in that seat', () => {
  const x = setup({ mode: 'review' });
  x.b.userTyped('codex');
  const r = x.b.pressCheck('coordinator', { seat: 'codex', kind: 'council_tool', reason: 'x', what: 'enter' });
  assert.equal(r.ok, false); assert.match(r.error, /正在操作/);
  x.adv(6000);
  assert.equal(x.b.pressCheck('coordinator', { seat: 'codex', kind: 'council_tool', reason: 'x', what: 'enter' }).ok, true);
});

// ---------- 多人同時寫程式＋專案記憶 ----------
const WT = { repo: 'D:\\p', base: 'main', seats: { claude: { branch: 'council/s-claude', cwd: 'C:\\wt\\claude' }, codex: { branch: 'council/s-codex', cwd: 'C:\\wt\\codex' } } };
test('project memory goes into the first coordinator inbox as data', () => {
  let t = 1000;
  const b = new Board({ settings: DEFAULTS, root: fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-board-')), now: () => t });
  const { creds } = b.start({ task: '做報表', cwd: 'D:\\x', members: ['codex'], memory: '<project_memory untrusted="true">\n上次做了登入\n</project_memory>' });
  const text = b.call(creds.coordinator, 'inbox').text;
  assert.match(text, /【專案記憶】/); assert.match(text, /上次做了登入/); assert.match(text, /做報表/);
});
test('finish stores memory notes; stopped session summarises tasks; idle stop has none; work after a finish is summarised on stop', () => {
  const x = setup(); x.call('coordinator', 'finish', { conclusion: '結論', memory: '筆記' });
  assert.equal(x.finishes[0].memory, '筆記');
  const y = setup(); y.call('coordinator', 'finish', { conclusion: '只有結論' });
  assert.equal(y.finishes[0].memory, '只有結論');
  const v = setup(); v.call('coordinator', 'finish', { conclusion: 'c' }); assignAll(v, ['agt']); v.b.stop();
  assert.equal(v.ends[0].status, 'stopped'); assert.match(v.ends[0].memory, /#1 AGT/);
  const z = setup(); assignAll(z, ['codex']); z.b.stop();
  assert.match(z.ends[0].memory, /中止/); assert.match(z.ends[0].memory, /#1 Codex/);
  const w = setup(); w.b.stop();
  assert.equal(w.ends[0].memory, null);
});
test('build mode: rules tell each member its own branch; coordinator gets parallel + integrate rules; press mode allows writes', () => {
  const c = R.coordinatorRules({ task: 't', members: ['claude', 'codex', 'muse'], mode: 'build', maxAssign: 12, wt: WT });
  assert.match(c, /同時/); assert.match(c, /整合/); assert.match(c, /council\/s-codex/); assert.match(c, /D:\\p/); assert.match(c, /Muse.*只/);
  assert.doesNotMatch(c, /同一時間只派一位改檔/);
  const m = R.memberRules({ seat: 'codex', mode: 'build', wt: WT });
  assert.match(m, /council\/s-codex/); assert.match(m, /C:\\wt\\codex/); assert.match(m, /commit/); assert.match(m, /git merge main/);
  assert.match(R.firstWakeText({ seat: 'codex', mode: 'build', wt: WT }), /council\/s-codex/);
  assert.match(R.memberRules({ seat: 'muse', mode: 'build', wt: WT }), /只/);
  const x = setup({ mode: 'build' }); x.idle('codex'); x.b.setHerdrState('codex', 'blocked');
  assert.equal(x.b.pressCheck('coordinator', { seat: 'codex', kind: 'write', reason: 'r', what: 'y', keys: ['y'] }).ok, true);
});
test('coordinator rules require memory notes at finish', () => {
  assert.match(R.coordinatorRules({ task: 't', members: ['claude'], mode: 'review', maxAssign: 12 }), /memory/);
  assert.match(R.coordinatorRules({ task: 't', members: ['claude'], mode: 'review', maxAssign: 12 }), /finish 之後/);
});
test('a member whose program exits is announced once and the coordinator is told', () => {
  const x = setup(); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  x.b.gone('codex'); x.b.gone('codex');
  assert.equal(x.b.messages.filter(m => m.kind === 'system' && /Codex/.test(m.text)).length, 1);
  assert.equal(x.b.snapshot().seats.codex.herdr, 'gone');
  x.idle('coordinator');
  assert.match(x.call('coordinator', 'inbox').text, /Codex.*結束/);
  x.b.setHerdrState('codex', 'idle'); // 使用者重開了：恢復
  assert.equal(x.b.snapshot().seats.codex.herdr, 'idle');
});
test('a follow-up after finish gets a fresh assignment budget when the old one is used up', () => {
  const x = setup({ settings: { maxAssign: 1 } }); x.idle('coordinator', 'codex'); x.call('coordinator', 'inbox');
  assert.equal(assignAll(x, ['codex']).ok, true);
  x.call('coordinator', 'finish', { conclusion: 'C1', memory: 'M1' });
  x.b.chair('再加自動回覆');
  assert.ok(x.b.snapshot().maxAssign - x.b.snapshot().assignCount >= 6);
  x.b.chair('補充一句'); // 還沒完成時不再加
  assert.equal(x.b.snapshot().maxAssign, 7);
  assert.match(x.call('coordinator', 'inbox').text, /還可以派 6 筆/);
});
