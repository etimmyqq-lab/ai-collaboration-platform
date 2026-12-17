const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'), path = require('node:path');
const { spawn } = require('node:child_process');

const SHIM = path.join(__dirname, '../src/mcp/council-mcp.js');
let server, port, calls = [];
test.before(async () => {
  server = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d).on('end', () => {
      const body = JSON.parse(b || '{}'); calls.push({ url: req.url, body });
      res.setHeader('content-type', 'application/json');
      const known = body.cred === 'GOOD' || (body.seat === 'agt' && body.paneId === 'w1:p9');
      if (req.url === '/bus/tools') return res.end(JSON.stringify(known ? { tools: [{ name: 'inbox', description: 'd', inputSchema: { type: 'object' } }] } : { tools: [] }));
      if (req.url === '/bus/call') return res.end(JSON.stringify(body.tool === 'boom' ? { ok: false, error: '爆了' } : { ok: true, text: `ran ${body.tool} ${JSON.stringify(body.args)}` }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); port = server.address().port;
});
const procs = [];
test.after(() => { for (const p of procs) p.kill(); server.close(); });
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HERDR/i.test(k)));

function shim(args, env = {}) {
  const p = spawn(process.execPath, [SHIM, ...args, '--port', String(port)], { env: { ...baseEnv, ...env } });
  procs.push(p);
  let out = '', err = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
  const lines = () => out.split('\n').filter(Boolean);
  const send = o => p.stdin.write(JSON.stringify(o) + '\n');
  const waitId = async id => { for (let i = 0; i < 200; i++) { const m = lines().map(l => JSON.parse(l)).find(x => x.id === id); if (m) return m; await new Promise(r => setTimeout(r, 20)); } throw new Error('no response ' + id + ' out=' + out + ' err=' + err); };
  return { p, send, waitId, lines, err: () => err };
}
const init = s => { s.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }); return s.waitId(1); };

test('initialize echoes protocolVersion', async () => {
  const s = shim(['--seat', 'codex', '--cred', 'GOOD']);
  const r = await init(s);
  assert.equal(r.result.protocolVersion, '2025-06-18'); assert.ok(r.result.capabilities.tools); s.p.kill();
});
test('notifications get no response and unknown method returns -32601 and ping works', async () => {
  const s = shim(['--seat', 'codex', '--cred', 'GOOD']); await init(s);
  s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  s.send({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
  s.send({ jsonrpc: '2.0', id: 3, method: 'ping' });
  assert.equal((await s.waitId(2)).error.code, -32601);
  assert.deepEqual((await s.waitId(3)).result, {});
  assert.equal(s.lines().length, 3); s.p.kill();
});
test('tools/list returns role tools from bus', async () => {
  const s = shim(['--seat', 'codex', '--cred', 'GOOD']); await init(s);
  s.send({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  assert.deepEqual((await s.waitId(4)).result.tools.map(t => t.name), ['inbox']); s.p.kill();
});
test('tools/call forwards and returns text', async () => {
  const s = shim(['--seat', 'codex', '--cred', 'GOOD']); await init(s); calls = [];
  s.send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'reply', arguments: { text: '好' } } });
  const r = await s.waitId(5);
  assert.equal(r.result.content[0].text, 'ran reply {"text":"好"}'); assert.ok(!r.result.isError);
  assert.deepEqual(calls[0].body, { cred: 'GOOD', seat: 'codex', paneId: null, socketPath: null, tool: 'reply', args: { text: '好' } }); s.p.kill();
});
test('bus error becomes isError result without closing', async () => {
  const s = shim(['--seat', 'codex', '--cred', 'GOOD']); await init(s);
  s.send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'boom', arguments: {} } });
  const r = await s.waitId(6);
  assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /爆了/);
  s.send({ jsonrpc: '2.0', id: 7, method: 'ping' }); assert.ok(await s.waitId(7)); s.p.kill();
});
test('no cred sends seat and paneId; rejected claim gives empty tool list', async () => {
  const ok = shim(['--seat', 'agt'], { HERDR_PANE_ID: 'w1:p9' }); await init(ok);
  ok.send({ jsonrpc: '2.0', id: 8, method: 'tools/list' });
  assert.equal((await ok.waitId(8)).result.tools.length, 1); ok.p.kill();
  const bad = shim(['--seat', 'agt'], { HERDR_PANE_ID: 'w1:p1' }); await init(bad);
  bad.send({ jsonrpc: '2.0', id: 9, method: 'tools/list' });
  assert.deepEqual((await bad.waitId(9)).result.tools, []); bad.p.kill();
});
test('backend down gives empty tools and isError calls', async () => {
  const p = spawn(process.execPath, [SHIM, '--seat', 'codex', '--cred', 'GOOD', '--port', '1'], { env: baseEnv }); procs.push(p);
  let out = ''; p.stdout.on('data', d => out += d);
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'inbox', arguments: {} } }) + '\n');
  for (let i = 0; i < 200 && out.split('\n').filter(Boolean).length < 2; i++) await new Promise(r => setTimeout(r, 20));
  const [a, b] = out.split('\n').filter(Boolean).map(JSON.parse).sort((x, y) => x.id - y.id);
  assert.deepEqual(a.result.tools, []); assert.equal(b.result.isError, true); p.kill();
});
