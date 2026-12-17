const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { createApp } = require('../../src/server/server');
const { DEFAULTS } = require('../../src/core/settings');
const { WAKE_LINE } = require('../../src/core/rules');

const FAKE = path.join(__dirname, '../fixtures/fake-herdr.js');
const SHIM = path.join(__dirname, '../../src/mcp/council-mcp.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(50); } };
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HERDR/i.test(k)));

let app, port, host, d, cookie, herdrLog;
test.before(async () => {
  d = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-int-'));
  herdrLog = path.join(d, 'herdr.log');
  process.env.FAKE_HERDR_LOG = herdrLog; process.env.FAKE_HERDR_STATE = path.join(d, 'herdr.json');
  app = createApp({ settings: { ...DEFAULTS, port: 0, dataDir: d, pollMs: 100 }, herdrBin: process.execPath, herdrPrefix: [FAKE], ensureAgyMcp: async () => {} });
  port = await app.listen(); host = `127.0.0.1:${port}`;
});
test.after(() => app.close());

const get = (p, headers = {}) => fetch(`http://${host}${p}`, { headers, redirect: 'manual' });
const api = (p, body, headers = {}) => fetch(`http://${host}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: `http://${host}`, ...headers }, body: JSON.stringify(body ?? {}) });

test('launch code exchange sets cookie and page loads', async () => {
  const r = await get('/?code=' + app.auth.newLaunchCode());
  assert.equal(r.status, 302);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^cw=/);
  const page = await get('/', { cookie });
  assert.equal(page.status, 200); assert.match(await page.text(), /<html/i);
  assert.equal((await get('/?code=bogus')).status, 403);
});
test('rejects foreign origin and wrong host', async () => {
  assert.equal((await api('/api/pause', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await api('/api/pause', {}, { cookie: '' })).status, 403);
  const r = await new Promise(res => require('node:http').get({ host: '127.0.0.1', port, path: '/api/state', headers: { host: 'localhost', cookie } }, res));
  assert.equal(r.statusCode, 403);
});
test('ws upgrade without cookie is refused', async () => {
  for (const p of ['/events', '/term']) {
    const err = await new Promise(res => { const w = new WebSocket(`ws://${host}${p}`, { origin: `http://${host}` }); w.on('open', () => res(null)); w.on('error', res); w.on('unexpected-response', (q, r) => res(r.statusCode)); });
    assert.ok(err, p);
  }
  const ok = await new Promise(res => { const w = new WebSocket(`ws://${host}/events`, { origin: `http://${host}`, headers: { cookie } }); w.on('message', m => { w.close(); res(JSON.parse(m)); }); w.on('error', () => res(null)); });
  assert.equal(ok.type, 'state');
});
test('start validates input', async () => {
  assert.equal((await api('/api/start', { task: 'x', cwd: path.join(d, 'nope'), mode: 'review', members: ['codex'] })).status, 400);
  assert.equal((await api('/api/start', { task: 'x', cwd: d, mode: 'review', members: ['bogus'] })).status, 400);
  assert.equal((await api('/api/start', { task: '', cwd: d, mode: 'review', members: ['codex'] })).status, 400);
});

function client(args, env = {}) {
  const p = spawn(process.execPath, [SHIM, ...args, '--port', String(port)], { env: { ...baseEnv, ...env } });
  let out = '', id = 0;
  p.stdout.on('data', x => out += x);
  return {
    p,
    async call(name, a = {}) {
      const myId = ++id;
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method: 'tools/call', params: { name, arguments: a } }) + '\n');
      const m = await until(() => out.split('\n').filter(Boolean).map(JSON.parse).find(x => x.id === myId));
      return { text: m.result.content[0].text, isError: !!m.result.isError };
    },
  };
}
const prompts = () => fs.existsSync(herdrLog) ? fs.readFileSync(herdrLog, 'utf8').trim().split('\n').map(JSON.parse).filter(l => l.argv.includes('prompt')).map(l => { const i = l.argv.indexOf('prompt'); return { to: l.argv[i + 1], text: l.argv[i + 2] }; }) : [];

let coordCred, codexCred;
test('end to end: coordinator assigns via mcp, member replies via mcp, coordinator gets wave and finishes', async () => {
  const r = await api('/api/start', { task: '審查登入流程', cwd: d, mode: 'review', members: ['codex', 'agt'] });
  assert.equal(r.status, 200, await r.clone().text());
  const run = app.runtime.runDir;
  coordCred = JSON.parse(fs.readFileSync(path.join(run, 'coordinator.json'), 'utf8')).mcpServers.council.args.at(-3);
  codexCred = /'--cred','([0-9a-f]+)'/.exec(fs.readFileSync(path.join(run, 'codex.cmd'), 'utf8'))[1];
  await until(() => prompts().some(p => p.to === 'coordinator'));
  const coord = client(['--seat', 'coordinator', '--cred', coordCred]);
  assert.match((await coord.call('inbox')).text, /審查登入流程/);
  assert.match((await coord.call('assign', { tasks: [{ to: 'codex', task: '看 A' }, { to: 'agt', task: '看 B' }] })).text, /第 1 波/);
  await until(() => prompts().some(p => p.to === 'codex') && prompts().some(p => p.to === 'agt'));
  const codex = client(['--seat', 'codex', '--cred', codexCred]);
  const agt = client(['--seat', 'agt'], { HERDR_PANE_ID: app.runtime.panes.agt, HERDR_SOCKET_PATH: 'C:\\Users\\x\\AppData\\Roaming\\herdr\\sessions\\council\\herdr.sock' });
  const otherSession = client(['--seat', 'agt'], { HERDR_PANE_ID: app.runtime.panes.agt, HERDR_SOCKET_PATH: 'C:\\Users\\x\\AppData\\Roaming\\herdr\\herdr.sock' });
  assert.equal((await otherSession.call('inbox')).isError, true);
  const intruder = client(['--seat', 'agt'], { HERDR_PANE_ID: 'w9:p9', HERDR_SOCKET_PATH: 'C:\\Users\\x\\AppData\\Roaming\\herdr\\sessions\\council\\herdr.sock' });
  assert.equal((await intruder.call('inbox')).isError, true);
  assert.match((await codex.call('inbox')).text, /看 A/);
  assert.match((await agt.call('inbox')).text, /看 B/);
  await codex.call('reply', { text: 'Codex：OK' });
  await agt.call('reply', { text: 'AGT：OK' });
  await until(() => prompts().filter(p => p.to === 'coordinator').length === 2);
  const wave = (await coord.call('inbox')).text;
  assert.match(wave, /Codex：OK/); assert.match(wave, /AGT：OK/);
  await coord.call('finish', { conclusion: '登入流程沒問題' });
  const ps = prompts();
  assert.equal(ps.filter(p => p.to === 'coordinator').length, 2);
  assert.ok(ps.filter(p => p.to === 'coordinator').every(p => p.text === WAKE_LINE));
  assert.equal(ps.filter(p => p.to === 'codex').length, 1); assert.ok(ps.find(p => p.to === 'codex').text.endsWith(WAKE_LINE));
  const dir = (await until(() => app.board.log?.dir));
  assert.equal(fs.readFileSync(path.join(dir, 'conclusion.md'), 'utf8').trim(), '登入流程沒問題');
  assert.equal((await (await get('/api/state', { cookie })).json()).active, true, 'still open for follow-ups');
  await api('/api/stop');
  for (const c of [coord, codex, agt, intruder, otherSession]) c.p.kill();
});
test('bus rejects revoked cred after stop', async () => {
  const c = client(['--seat', 'codex', '--cred', codexCred]);
  const r = await c.call('inbox'); assert.equal(r.isError, true); c.p.kill();
  const t = await fetch(`http://${host}/bus/tools`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cred: coordCred, seat: 'coordinator' }) });
  assert.deepEqual((await t.json()).tools, []);
});
test('coordinator peeks and presses member panes within the chosen level', async () => {
  const r = await api('/api/start', { task: '代按測試', cwd: d, mode: 'review', members: ['codex', 'muse'], press: 'safe' });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(app.board.press, 'safe');
  const cred = JSON.parse(fs.readFileSync(path.join(app.runtime.runDir, 'coordinator.json'), 'utf8')).mcpServers.council.args.at(-3);
  await until(() => app.runtime.timer); // launch 跑完（開始輪詢）
  const coord = client(['--seat', 'coordinator', '--cred', cred]);
  const idleTry = await coord.call('press', { seat: 'codex', keys: ['enter'], kind: 'council_tool', reason: 'x' });
  assert.equal(idleTry.isError, true); assert.match(idleTry.text, /確認畫面/);
  const stFile = process.env.FAKE_HERDR_STATE;
  await until(() => { // 假 herdr 每次呼叫都整份覆寫狀態檔：寫到生效為止
    try { const st = JSON.parse(fs.readFileSync(stFile, 'utf8')); st.agents.find(a => a.name === 'codex').agent_status = 'blocked'; fs.writeFileSync(stFile, JSON.stringify(st)); } catch {}
    return app.board.seats.codex.herdr === 'blocked';
  });
  const peek = await coord.call('peek', { seat: 'codex' });
  assert.equal(peek.isError, false); assert.match(peek.text, /fake screen w1:p\d/);
  const ok = await coord.call('press', { seat: 'codex', keys: ['down', 'enter'], kind: 'council_tool', reason: '允許 inbox' });
  assert.equal(ok.isError, false, ok.text);
  const sent = fs.readFileSync(herdrLog, 'utf8').trim().split('\n').map(JSON.parse).find(l => l.argv?.includes('send-keys'));
  assert.deepEqual(sent.argv.slice(-2), ['down', 'enter']);
  const no = await coord.call('press', { seat: 'codex', keys: ['enter'], kind: 'exec', reason: '跑測試' });
  assert.equal(no.isError, true); assert.match(no.text, /ask_user/);
  for (const keys of [[], ['r', 'm', 'enter']]) assert.equal((await coord.call('press', { seat: 'codex', keys, kind: 'council_tool', reason: 'x' })).isError, true);
  const muse = await coord.call('peek', { seat: 'muse' });
  assert.equal(muse.isError, true); assert.match(muse.text, /沒有連線/);
  assert.ok(app.board.messages.some(m => m.kind === 'press' && /允許 inbox/.test(m.text)));
  await api('/api/stop'); coord.p.kill();
});
test('per-seat terminal: /term?seat streams that pane and forwards input and resize', async () => {
  const r = await api('/api/start', { task: '終端機測試', cwd: d, mode: 'review', members: ['codex'] });
  assert.equal(r.status, 200, await r.clone().text());
  await until(() => app.runtime.timer);
  assert.deepEqual(app.board.snapshot().terms, ['coordinator', 'codex']);
  const open = seat => new Promise((res, rej) => {
    const w = new WebSocket(`ws://${host}/term?seat=${seat}&cols=70&rows=12`, { origin: `http://${host}`, headers: { cookie } });
    let got = ''; w.on('message', m => { got += m.toString(); w.got = got; }); w.on('open', () => res(w)); w.on('error', rej);
  });
  const bad = await open('bogus');
  await until(() => bad.readyState === WebSocket.CLOSED); assert.match(bad.got ?? '', /沒有這個席位|還沒啟動/);
  const w = await open('codex');
  await until(() => /fake term t-w1:p\d/.test(w.got ?? ''));
  w.send(JSON.stringify({ t: 'in', d: '你好\r', typed: true }));
  await until(() => /echo:你好/.test(w.got));
  assert.ok(app.board.seats.codex.holdUntil > Date.now(), '打字要暫停叫醒');
  w.send(JSON.stringify({ t: 'resize', cols: 90, rows: 30 }));
  const logged = () => fs.readFileSync(herdrLog, 'utf8').trim().split('\n').map(JSON.parse);
  await until(() => logged().some(l => l.stdin && JSON.parse(l.stdin).type === 'terminal.resize'));
  const ctl = logged().find(l => l.argv?.includes('control'));
  assert.deepEqual(ctl.argv.slice(-6), ['t-' + app.runtime.panes.codex, '--takeover', '--cols', '70', '--rows', '12']);
  // 同一格第二個分頁連上：舊的收到 4001（被取代），新的拿到畫面
  const closed1 = new Promise(res => w.on('close', code => res(code)));
  const w2 = await open('codex');
  assert.equal(await closed1, 4001);
  await until(() => /fake term/.test(w2.got ?? ''));
  // 停止場次：終端機連線全部關掉
  const closed2 = new Promise(res => w2.on('close', code => res(code)));
  await api('/api/stop');
  assert.ok(await closed2);
});
test('terminal endpoint survives junk messages and defaults missing sizes', async () => {
  const r = await api('/api/start', { task: '終端機邊界', cwd: d, mode: 'review', members: ['codex'] });
  assert.equal(r.status, 200);
  await until(() => app.runtime.timer);
  const w = await new Promise((res, rej) => { const x = new WebSocket(`ws://${host}/term?seat=codex`, { origin: `http://${host}`, headers: { cookie } }); x.on('message', m => { x.got = (x.got ?? '') + m; }); x.on('open', () => res(x)); x.on('error', rej); });
  await until(() => /fake term/.test(w.got ?? ''));
  for (const junk of ['null', '[]', '1', '"x"', '{"t":"resize","cols":null,"rows":""}']) w.send(junk);
  w.send(JSON.stringify({ t: 'in', d: 'still alive\r', typed: true }));
  await until(() => /echo:still alive/.test(w.got));
  const logged = fs.readFileSync(herdrLog, 'utf8').trim().split('\n').map(JSON.parse);
  const ctl = logged.filter(l => l.argv?.includes('control')).at(-1);
  assert.deepEqual(ctl.argv.slice(-4), ['--cols', '100', '--rows', '30']);
  assert.ok(!logged.some(l => l.stdin && /"cols":20,"rows":5/.test(l.stdin)), 'null 尺寸不能把終端機壓成 20x5');
  await api('/api/stop'); w.close();
});
test('stopping while launching does not publish the old seats', async () => {
  const r = await api('/api/start', { task: '啟動中停止', cwd: d, mode: 'review', members: ['codex'] });
  assert.equal(r.status, 200);
  await api('/api/stop');
  await sleep(3000);
  assert.deepEqual(app.board.terms, []);
  assert.equal(app.runtime.timer, null);
});

test('build mode: each coder gets its own worktree; finish memory becomes a project card that chains into the next session', async () => {
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-proj-')));
  fs.writeFileSync(path.join(proj, 'readme.txt'), 'hi');
  const lines = () => fs.readFileSync(herdrLog, 'utf8').trim().split('\n').map(JSON.parse).filter(l => l.argv);
  const before = lines().length;
  const r = await api('/api/start', { task: '做一個計算機\n細節', cwd: proj, mode: 'build', members: ['claude', 'codex', 'muse'] });
  assert.equal(r.status, 200, await r.clone().text());
  const st = await until(async () => { const s = await (await get('/api/state', { cookie })).json(); return s.branches?.codex && s; });
  assert.match(st.branches.claude, /^council\/.+-claude$/); assert.equal(st.branches.muse, undefined);
  assert.ok(st.messages.some(m => m.kind === 'system' && /git/.test(m.text)), 'tells the user the folder was initialised');
  const runs = await until(() => { const l = lines().slice(before).filter(x => x.argv.includes('run')); return l.length >= 3 && l; });
  const wtRoot = path.join(d, 'worktrees');
  assert.ok(runs.some(x => /codex/.test(x.argv.at(-1)) && x.argv.at(-1).includes(path.join(wtRoot)) ), 'codex starts inside its worktree');
  assert.ok(runs.some(x => /coordinator/.test(x.argv.at(-1)) && x.argv.at(-1).includes(proj)), 'coordinator stays in the project');
  assert.match(fs.readFileSync(path.join(app.runtime.runDir, 'claude-rules.md'), 'utf8'), /council\/.+-claude/);
  const coordCred2 = JSON.parse(fs.readFileSync(path.join(app.runtime.runDir, 'coordinator.json'), 'utf8')).mcpServers.council.args.at(-3);
  const coord = client(['--seat', 'coordinator', '--cred', coordCred2]);
  await coord.call('finish', { conclusion: '完成', memory: '計算機做好了，待辦：加測試' });
  coord.p.kill();
  await until(async () => (await (await get('/api/projects', { cookie })).json()).projects.some(x => x.path === proj));
  await api('/api/stop');
  const list = await (await get('/api/projects', { cookie })).json();
  const p = list.projects.find(x => x.path === proj);
  assert.equal(p.count, 1);
  const one = await (await get(`/api/projects/get?id=${p.id}`, { cookie })).json();
  assert.equal(one.cards[0].memory, '計算機做好了，待辦：加測試'); assert.equal(one.cards[0].topic, '做一個計算機');
  assert.equal((await (await get(`/api/projects/lookup?cwd=${encodeURIComponent(proj)}`, { cookie })).json()).count, 1);
  // 下一場同專案：主持人第一次 inbox 收到記憶
  const r2 = await api('/api/start', { task: '加測試', cwd: proj, mode: 'review', members: ['codex'] });
  assert.equal(r2.status, 200);
  const c3 = JSON.parse(fs.readFileSync(path.join(app.runtime.runDir, 'coordinator.json'), 'utf8')).mcpServers.council.args.at(-3);
  const co = client(['--seat', 'coordinator', '--cred', c3]);
  assert.match((await co.call('inbox')).text, /計算機做好了/);
  co.p.kill(); await api('/api/stop');
  assert.equal((await (await get(`/api/projects/get?id=${p.id}`, { cookie })).json()).cards.length, 1, 'idle stop leaves no card');
  assert.equal((await api('/api/projects/delete-card', { id: p.id, cardId: one.cards[0].id })).status, 200);
  assert.equal((await (await get(`/api/projects/get?id=${p.id}`, { cookie })).json()).cards.length, 0);
  assert.equal((await get('/api/projects')).status, 403, 'needs the ui cookie');
});
test('build mode refuses a dirty repo and a build with no coder', async () => {
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-dirty-')));
  const g = (...a) => require('node:child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: proj });
  g('init', '-q'); fs.writeFileSync(path.join(proj, 'x'), '1'); g('add', '-A'); g('commit', '-qm', 'i'); fs.writeFileSync(path.join(proj, 'x'), '2');
  const r = await api('/api/start', { task: 't', cwd: proj, mode: 'build', members: ['codex'] });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /commit/);
  const r2 = await api('/api/start', { task: 't', cwd: proj, mode: 'build', members: ['muse'] });
  assert.equal(r2.status, 400);
  assert.equal((await (await get('/api/state', { cookie })).json()).active, false);
});
test('build mode: two quick starts → one wins, the other is refused; coders can reach the main repo', async () => {
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-race-')));
  fs.writeFileSync(path.join(proj, 'a.txt'), '1');
  const body = { task: 't', cwd: proj, mode: 'build', members: ['claude', 'codex'] };
  const [a, b] = await Promise.all([api('/api/start', body), api('/api/start', body)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const run = app.runtime.runDir;
  assert.ok(fs.readFileSync(path.join(run, 'codex.cmd'), 'utf8').includes('writable_roots'), 'codex can write the repo .git');
  assert.ok(fs.readFileSync(path.join(run, 'claude.cmd'), 'utf8').includes(`--add-dir "${proj}"`));
  await api('/api/stop');
});
test('a member CLI that exits after starting is reported on the board', async () => {
  assert.equal((await api('/api/start', { task: 't', cwd: d, mode: 'review', members: ['codex', 'agt'] })).status, 200);
  const stateOf = async () => (await (await get('/api/state', { cookie })).json());
  await until(async () => (await stateOf()).seats.codex.herdr === 'idle', 15000);
  const st = process.env.FAKE_HERDR_STATE;
  await until(async () => { // 假 herdr 每次呼叫都會整份覆寫狀態檔：一直移除到偵測到為止
    try { const j = JSON.parse(fs.readFileSync(st, 'utf8')); j.agents = j.agents.filter(a => a.name !== 'codex'); fs.writeFileSync(st, JSON.stringify(j)); } catch {}
    return (await stateOf()).seats.codex.herdr === 'gone';
  }, 15000);
  const s = await stateOf();
  assert.ok(s.messages.some(m => m.kind === 'system' && /Codex 的程式已經結束/.test(m.text)));
  assert.notEqual(s.seats.agt.herdr, 'gone');
  await api('/api/stop');
});
