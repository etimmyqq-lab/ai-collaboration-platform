const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Herdr, HerdrError, cleanEnv } = require('../src/herdr/herdr');
const FAKE = path.join(__dirname, 'fixtures/fake-herdr.js');

function mk(extraEnv = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-h-'));
  const env = { FAKE_HERDR_LOG: path.join(d, 'log'), FAKE_HERDR_STATE: path.join(d, 'state.json'), HERDR_PANE_ID: 'x', HERDR_ENV: '1', ...extraEnv };
  const h = new Herdr({ bin: process.execPath, prefixArgs: [FAKE], baseEnv: { ...process.env, ...env } });
  const log = () => fs.readFileSync(env.FAKE_HERDR_LOG, 'utf8').trim().split('\n').map(JSON.parse);
  return { h, log, d };
}
test('cleanEnv drops HERDR_ vars', async () => {
  const { h, log } = mk(); await h.panes();
  assert.deepEqual(log()[0].herdrEnv, []);
});
test('cleanEnv drops NO_COLOR so CLIs in panes keep colors', () => {
  assert.deepEqual(cleanEnv({ NO_COLOR: '1', PATH: 'x', HERDR_ENV: '1' }), { PATH: 'x' });
});
test('call passes --session council first', async () => {
  const { h, log } = mk(); await h.panes();
  assert.deepEqual(log()[0].argv.slice(0, 4), ['--session', 'council', 'pane', 'list']);
});
test('error json becomes HerdrError with code', async () => {
  const { h } = mk();
  await assert.rejects(h.rename('nobody', 'x'), e => e instanceof HerdrError && e.code === 'agent_not_found');
});
test('prompt always uses --wait and stalled is returned not thrown', async () => {
  const { h, log } = mk({ FAKE_HERDR_STALL: '1' });
  await h.runInPane('w1:p1', 'codex'); await h.waitAgentInPane('w1:p1', 5000); await h.rename('w1:p1', 'codex');
  const r = await h.prompt('codex', '【協作】你有新訊息');
  assert.equal(r.code, 'agent_prompt_stalled');
  const p = log().find(l => l.argv.includes('prompt')).argv;
  assert.ok(p.includes('--wait')); assert.ok(p.includes('【協作】你有新訊息'));
});
test('blocked prompt is returned with code', async () => {
  const { h, d } = mk();
  await h.runInPane('w1:p1', 'codex'); await h.waitAgentInPane('w1:p1', 5000); await h.rename('w1:p1', 'codex');
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8')); st.agents[0].agent_status = 'blocked';
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify(st));
  assert.equal((await h.prompt('codex', 'x')).code, 'agent_blocked');
});
test('waitAgentInPane polls until agent appears and split returns pane id', async () => {
  const { h } = mk();
  const p = await h.split('w1:p1', 'right', { cwd: 'D:\\x' });
  assert.equal(p, 'w1:p2');
  await h.runInPane(p, 'agy');
  const a = await h.waitAgentInPane(p, 5000, 10);
  assert.equal(a.agent, 'agy');
  const states = await h.states();
  assert.deepEqual(Object.values(states), []); // 尚未命名
  await h.rename(p, 'agt');
  assert.deepEqual(await h.states(), { agt: 'idle' });
});
test('resetSession stops then deletes the saved session without --session', async () => {
  const { h, log } = mk(); await h.resetSession();
  assert.deepEqual(log().slice(-2).map(l => l.argv), [['session', 'stop', 'council'], ['session', 'delete', 'council']]);
});
test('readPane reads visible text of a pane; sendPaneKeys sends keys to a pane', async () => {
  const { h, log } = mk();
  const txt = await h.readPane('w1:p2', 40);
  assert.equal(txt, 'fake screen w1:p2');
  await h.sendPaneKeys('w1:p2', ['down', 'enter']);
  const argv = log().map(l => l.argv.slice(2));
  assert.deepEqual(argv[0], ['pane', 'read', 'w1:p2', '--source', 'visible', '--lines', '40']);
  assert.deepEqual(argv[1], ['pane', 'send-keys', 'w1:p2', 'down', 'enter']);
});
test('terminalId finds the terminal of a pane', async () => {
  const { h } = mk();
  assert.equal(await h.terminalId('w1:p1'), 't-w1:p1');
  assert.equal(await h.terminalId('w9:p9'), null);
});
test('control streams decoded bytes and sends input/resize as JSON lines', async () => {
  const { h, log } = mk();
  const c = h.control('t-w1:p1', { cols: 70, rows: 12 });
  let got = '';
  await new Promise((res, rej) => { c.onData(d => { got += d; if (got.includes('fake term')) res(); }); setTimeout(() => rej(new Error('no data: ' + got)), 5000); });
  assert.match(got, /fake term t-w1:p1/);
  c.input('中文 ok\r'); c.resize(80, 20);
  await new Promise((res, rej) => { c.onData(d => { got += d; if (got.includes('echo:')) res(); }); setTimeout(() => rej(new Error('no echo')), 5000); });
  for (let i = 0; i < 50 && log().filter(x => x.stdin).length < 2; i++) await new Promise(r => setTimeout(r, 100));
  const exited = new Promise(r => c.onExit(r)); c.kill(); await exited;
  const l = log();
  assert.deepEqual(l[0].argv, ['--session', 'council', 'terminal', 'session', 'control', 't-w1:p1', '--takeover', '--cols', '70', '--rows', '12']);
  const sent = l.filter(x => x.stdin).map(x => JSON.parse(x.stdin));
  assert.deepEqual(sent[0], { type: 'terminal.input', bytes: Buffer.from('中文 ok\r').toString('base64') });
  assert.deepEqual(sent[1], { type: 'terminal.resize', cols: 80, rows: 20 });
});
