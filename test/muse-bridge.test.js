const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { MuseBridge } = require('../src/server/muse');

test('in-flight Muse task is abandoned after the deadline so Muse becomes wakeable again', () => {
  let t = 0; const states = [], notes = [];
  const board = Object.assign(new EventEmitter(), { active: true, members: ['muse'], mode: 'review', sessionId: 's',
    setHerdrState: (seat, st) => states.push(st), snapshot: () => ({ tasks: [{ id: 1, to: 'muse', status: 'queued' }] }), call: () => ({ ok: true, text: '任務' }) });
  const runtime = Object.assign(new EventEmitter(), { creds: { muse: 'c' } });
  const b = new MuseBridge({ board, runtime, settings: { museDeadMs: 1e12, museTaskMs: 360000 }, notify: x => notes.push(x), now: () => t });
  b.close();
  const ws = Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, terminate() {} });
  runtime.emit('muse-socket', ws); ws.emit('message', JSON.stringify({ type: 'hello' }));
  runtime.emit('muse-wake');
  assert.equal(states.at(-1), 'working');
  t = 360001; b._check();
  assert.equal(b.inflight, null); assert.equal(states.at(-1), 'idle'); assert.match(notes.at(-1), /Muse/);
});

function bridge() {
  let t = 0;
  const board = Object.assign(new EventEmitter(), { active: true, members: ['muse'], mode: 'review', sessionId: 's', setHerdrState() {}, snapshot: () => ({ tasks: [] }), call: () => ({ ok: true, text: '' }) });
  const runtime = Object.assign(new EventEmitter(), { creds: { muse: 'c' } });
  const b = new MuseBridge({ board, runtime, settings: { museDeadMs: 1e12 }, now: () => t });
  b.close();
  const ws = Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, terminate() {} });
  runtime.emit('muse-socket', ws); ws.emit('message', JSON.stringify({ type: 'hello' }));
  return { b, ws };
}
test('request sends a reqId message and resolves with the matching result', async () => {
  const { b, ws } = bridge();
  const p = b.request({ type: 'peek' }, 1000);
  const sent = ws.sent.find(m => m.type === 'peek'); assert.ok(sent.reqId);
  ws.emit('message', JSON.stringify({ type: 'result', reqId: 'other', ok: true }));
  ws.emit('message', JSON.stringify({ type: 'result', reqId: sent.reqId, ok: true, buttons: [{ id: 1, label: '重新產生' }] }));
  const r = await p; assert.equal(r.ok, true); assert.equal(r.buttons[0].label, '重新產生');
});
test('request fails fast when extension not connected, and times out otherwise', async () => {
  const { b, ws } = bridge();
  const r = await b.request({ type: 'peek' }, 20); assert.equal(r.ok, false); assert.match(r.error, /沒有回應/);
  b.connected = false; ws.readyState = 3;
  const r2 = await b.request({ type: 'peek' }, 1000); assert.equal(r2.ok, false); assert.match(r2.error, /沒有連線/);
});
