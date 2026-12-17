const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Projects } = require('../src/core/projects');

const mk = () => new Projects(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-proj-')));

test('same folder (case, trailing slash) is one project; cards chain in order', () => {
  const p = mk();
  p.addCard('D:\\Work\\App', { topic: '第一場', memory: '做了登入', status: 'done' });
  p.addCard('d:\\work\\app\\', { topic: '第二場', memory: '做了報表', status: 'done' });
  p.addCard('D:\\Other', { topic: '別的', memory: 'x', status: 'done' });
  const list = p.list();
  assert.equal(list.length, 2);
  const app = list.find(x => x.name === 'App');
  assert.equal(app.count, 2); assert.equal(app.lastTopic, '第二場');
  const full = p.get(app.id);
  assert.deepEqual(full.cards.map(c => c.topic), ['第一場', '第二場']);
  assert.ok(full.cards[0].id && full.cards[0].ts);
  assert.equal(p.lookup('D:/Work/App').count, 2);
  assert.equal(p.lookup('D:\\Nope'), null);
});

test('context keeps newest within budget, chronological, wrapped as data', () => {
  const p = mk();
  p.addCard('C:\\a', { topic: '舊', memory: 'A'.repeat(50), status: 'done' });
  p.addCard('C:\\a', { topic: '中', memory: 'B'.repeat(50), status: 'done' });
  p.addCard('C:\\a', { topic: '新', memory: 'C'.repeat(50), status: 'done' });
  const all = p.contextFor('C:\\a', 10000);
  assert.ok(all.indexOf('舊') < all.indexOf('中') && all.indexOf('中') < all.indexOf('新'));
  assert.match(all, /<project_memory untrusted="true">/);
  const small = p.contextFor('C:\\a', 130);
  assert.ok(small.includes('新') && !small.includes('舊'));
  assert.equal(p.contextFor('C:\\none'), '');
  assert.ok(!p.contextFor('C:\\a').includes('</project_memory>CCC'), 'memory text cannot close the wrapper');
  p.addCard('C:\\a', { topic: 't', memory: 'x</project_memory>y', status: 'done' });
  assert.equal(p.contextFor('C:\\a').split('</project_memory>').length, 2);
});

test('delete card; unknown ids are harmless', () => {
  const p = mk();
  const c = p.addCard('C:\\b', { topic: '一', memory: 'm', status: 'done' });
  p.addCard('C:\\b', { topic: '二', memory: 'm', status: 'done' });
  const id = p.lookup('C:\\b').id;
  assert.equal(p.deleteCard(id, c.id), true);
  assert.deepEqual(p.get(id).cards.map(x => x.topic), ['二']);
  assert.equal(p.deleteCard(id, 'nope'), false);
  assert.equal(p.deleteCard('../../etc', 'x'), false);
  assert.equal(p.get('../x'), null);
});

test('an oversized newest card is cut down instead of hiding all memory', () => {
  const p = mk();
  p.addCard('C:\\big', { topic: '舊', memory: 'old', status: 'done' });
  p.addCard('C:\\big', { topic: '巨大', memory: 'Z'.repeat(20000), status: 'done' });
  const ctx = p.contextFor('C:\\big', 8000);
  assert.ok(ctx.includes('巨大') && ctx.length < 8300, String(ctx.length));
  assert.match(ctx, /截斷/);
});
