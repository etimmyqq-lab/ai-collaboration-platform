const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventLog, readEvents, renderTranscript, markInterrupted } = require('../src/core/eventlog');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-'));

test('append adds increasing seq and session_id', () => {
  const log = EventLog.create(tmp(), 't', 'S1');
  const a = log.append('a', { x: 1 }), b = log.append('b');
  assert.equal(a.seq, 1); assert.equal(b.seq, 2);
  const ev = readEvents(log.dir);
  assert.deepEqual(ev.map(e => [e.seq, e.session_id, e.type]), [[1, 'S1', 'a'], [2, 'S1', 'b']]);
});
test('readEvents skips a truncated last line', () => {
  const log = EventLog.create(tmp(), 't', 'S');
  log.append('a');
  fs.appendFileSync(path.join(log.dir, 'events.jsonl'), '{"ts":"x","ty');
  assert.equal(readEvents(log.dir).length, 1);
});
test('finalize records done vs stopped distinctly', () => {
  const a = EventLog.create(tmp(), 'a', 'S'); a.finalize({ status: 'done', conclusion: '結論Y' });
  const b = EventLog.create(tmp(), 'b', 'S'); b.finalize({ status: 'stopped', conclusion: null });
  assert.equal(readEvents(a.dir).at(-1).status, 'done'); assert.equal(readEvents(b.dir).at(-1).status, 'stopped');
  assert.match(fs.readFileSync(path.join(a.dir, 'conclusion.md'), 'utf8'), /結論Y/);
  assert.ok(!fs.existsSync(path.join(b.dir, 'conclusion.md')));
});
test('transcript renders board messages with from→to', () => {
  const md = renderTranscript([{ ts: '2026-12-13T12:00:00.000Z', type: 'start', task: '任務T', members: ['codex'] },
    { ts: '2026-12-13T12:00:01.000Z', type: 'message', from: 'coordinator', to: 'codex', kind: 'task', text: '審查X' }]);
  assert.match(md, /主持人 → Codex/); assert.match(md, /審查X/);
});
test('markInterrupted renders sessions without end event', () => {
  const root = tmp();
  const a = EventLog.create(root, 'a', 'S'); a.finalize({ status: 'done', conclusion: null });
  const b = EventLog.create(root, 'b', 'S'); b.append('message', { from: 'coordinator', to: 'agt', kind: 'task', text: 'hi' });
  assert.deepEqual(markInterrupted(root), [b.dir]);
  assert.equal(readEvents(b.dir).at(-1).status, 'interrupted');
});
