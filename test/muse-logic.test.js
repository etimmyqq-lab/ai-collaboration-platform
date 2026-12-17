const test = require('node:test');
const assert = require('node:assert/strict');
const { initialState, step } = require('../extension/muse-logic');

const base = { userCount: 1, replyCount: 1 };
const S = o => ({ userCount: 1, replyCount: 1, lastText: '', generating: false, doneMarker: false, sendReady: false, errorKind: null, ...o });
const run = (seq) => { let s = initialState(base, 0); for (const [t, snap] of seq) s = step(s, snap, t); return s; };
const R = o => S({ userCount: 2, replyCount: 2, ...o });

test('delivered when user message count grows', () => assert.equal(run([[100, S({ userCount: 2 })]]).phase, 'delivered'));
test('undelivered after deliverMs', () => {
  const s = run([[0, S()], [16000, S()]]);
  assert.equal(s.phase, 'error'); assert.equal(s.error.kind, 'undelivered');
});
test('done requires new reply, not generating, marker, stable text', () => {
  assert.notEqual(run([[0, R({ lastText: 'A', doneMarker: true })]]).phase, 'done');
  const s = run([[0, R({ lastText: 'A', doneMarker: true })], [3100, R({ lastText: 'A', doneMarker: true })]]);
  assert.equal(s.phase, 'done'); assert.equal(s.text, 'A');
});
test('not done while still generating', () => {
  const s = run([[0, R({ lastText: 'A', doneMarker: true, generating: true })], [9000, R({ lastText: 'A', doneMarker: true, generating: true })]]);
  assert.equal(s.phase, 'generating');
});
test('not done without done marker or send ready', () => {
  assert.equal(run([[0, R({ lastText: 'A' })], [9000, R({ lastText: 'A' })]]).phase, 'generating');
  assert.equal(run([[0, R({ lastText: 'A', sendReady: true })], [3100, R({ lastText: 'A', sendReady: true })]]).phase, 'done');
});
test('text change resets stability', () => {
  const m = { doneMarker: true };
  const seq = [[0, R({ lastText: 'A', ...m })], [2000, R({ lastText: 'AB', ...m })], [4000, R({ lastText: 'AB', ...m })]];
  assert.notEqual(run(seq).phase, 'done');
  assert.equal(run([...seq, [5100, R({ lastText: 'AB', ...m })]]).phase, 'done');
});
test('empty text while generating is not done', () => {
  const seq = []; for (let t = 0; t <= 200000; t += 10000) seq.push([t, R({ generating: true })]);
  assert.equal(run(seq).phase, 'generating');
  seq.push([201000, R({ lastText: '收到', doneMarker: true })], [204100, R({ lastText: '收到', doneMarker: true })]);
  const s = run(seq); assert.equal(s.phase, 'done'); assert.equal(s.text, '收到');
});
test('empty text and no generation until timeout gives empty', () => {
  const s = run([[0, R()], [100000, R()], [300001, R()]]);
  assert.equal(s.phase, 'error'); assert.equal(s.error.kind, 'empty');
});
test('timeout while generating gives timeout', () => {
  const s = run([[0, R({ generating: true, lastText: 'x' })], [300001, R({ generating: true, lastText: 'xy' })]]);
  assert.equal(s.error.kind, 'timeout');
});
test('errorKind wins immediately', () => {
  assert.equal(run([[0, S({ errorKind: 'quota' })]]).error.kind, 'quota');
  assert.equal(run([[0, R({ lastText: 'A' })], [10, R({ errorKind: 'challenge' })]]).error.kind, 'challenge');
});
test('terminal states stay terminal', () => {
  const s = run([[0, S({ errorKind: 'quota' })], [10, R({ lastText: 'A', doneMarker: true })], [5000, R({ lastText: 'A', doneMarker: true })]]);
  assert.equal(s.phase, 'error');
});
test('adapter carries muse selectors and limit', () => {
  const { ADAPTER } = require('../extension/muse-logic');
  assert.ok(ADAPTER.input.includes('[data-testid=composer-input][contenteditable=true]'));
  assert.equal(ADAPTER.maxChars, 30000);
});
test('fitText caps text at maxChars with notice', () => {
  const { fitText } = require('../extension/muse-logic');
  assert.equal(fitText('abc', 10), 'abc');
  const t = fitText('x'.repeat(50), 30); assert.ok(t.length <= 30); assert.match(t, /截斷/);
});
