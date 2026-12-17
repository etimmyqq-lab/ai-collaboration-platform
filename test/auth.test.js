const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createAuth, loadOrCreateExtToken, resetExtToken } = require('../src/server/auth');

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const mk = (o = {}) => { let t = 0; const a = createAuth({ host: '127.0.0.1:5300', extToken: 'E'.repeat(48), extOrigin: EXT, now: () => t, ...o }); return { a, adv: ms => { t += ms; } }; };
const req = (headers, url = '/') => ({ headers: { host: '127.0.0.1:5300', ...headers }, url });

test('launch code is single use and expires after 30s', () => {
  const { a, adv } = mk();
  const c1 = a.newLaunchCode();
  assert.ok(a.exchange(c1)); assert.equal(a.exchange(c1), null);
  const c2 = a.newLaunchCode(); adv(30001); assert.equal(a.exchange(c2), null);
  assert.equal(a.exchange('nope'), null);
});
test('cookie is HttpOnly SameSite=Strict', () => {
  const { a } = mk(); const v = a.exchange(a.newLaunchCode());
  const h = a.cookieHeader(v);
  assert.match(h, /HttpOnly/); assert.match(h, /SameSite=Strict/); assert.match(h, /Path=\//);
});
test('rejects foreign origin and missing cookie', () => {
  const { a } = mk(); const v = a.exchange(a.newLaunchCode());
  const cookie = `cw=${v}`;
  assert.equal(a.checkUi(req({ cookie, origin: 'http://127.0.0.1:5300' })), true);
  assert.equal(a.checkUi(req({ cookie })), true); // 同源 GET 可能不帶 Origin
  assert.equal(a.checkUi(req({ cookie, origin: 'https://evil.example' })), false);
  assert.equal(a.checkUi(req({ origin: 'http://127.0.0.1:5300' })), false);
  assert.equal(a.checkUi(req({ cookie: 'cw=wrong' })), false);
});
test('rejects wrong host header', () => {
  const { a } = mk(); const v = a.exchange(a.newLaunchCode());
  assert.equal(a.checkUi({ headers: { host: 'localhost:5300', cookie: `cw=${v}` }, url: '/' }), false);
  assert.equal(a.checkHost({ headers: { host: '127.0.0.1:5300.evil.com' } }), false);
});
test('extension needs exact origin and token', () => {
  const { a } = mk();
  const ok = req({ origin: EXT }, '/muse?token=' + 'E'.repeat(48));
  assert.equal(a.checkExt(ok), true);
  assert.equal(a.checkExt(req({ origin: 'chrome-extension://other' }, '/muse?token=' + 'E'.repeat(48))), false);
  assert.equal(a.checkExt(req({ origin: EXT }, '/muse?token=bad')), false);
  assert.equal(a.checkExt(req({}, '/muse?token=' + 'E'.repeat(48))), false);
});
test('ext token file created once and reset changes it', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-')), 'ext_token.txt');
  const t1 = loadOrCreateExtToken(f); assert.match(t1, /^[0-9a-f]{48}$/);
  assert.equal(loadOrCreateExtToken(f), t1);
  const t2 = resetExtToken(f); assert.notEqual(t2, t1); assert.equal(loadOrCreateExtToken(f), t2);
});
