// 本機網頁的存取控制：一次性啟動碼→cookie；Host 精確比對；擴充功能用固定 origin＋金鑰。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const rand = n => crypto.randomBytes(n).toString('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookieOf = req => (/(?:^|;\s*)cw=([0-9a-f]+)/.exec(req.headers.cookie || '') || [])[1];

function createAuth({ host, extToken, extOrigin, now = () => Date.now() }) {
  const codes = new Map(); // code -> expiry
  const sessions = new Set();
  const uiOrigin = `http://${host}`;
  const checkHost = req => req.headers.host === host;
  return {
    checkHost,
    newLaunchCode() { const c = rand(16); codes.set(c, now() + 30000); return c; },
    exchange(code) {
      const exp = codes.get(code); codes.delete(code);
      if (!exp || now() > exp) return null;
      const v = rand(24); sessions.add(v); return v;
    },
    cookieHeader: v => `cw=${v}; HttpOnly; SameSite=Strict; Path=/`,
    checkUi(req) {
      if (!checkHost(req)) return false;
      const o = req.headers.origin;
      if (o !== undefined && o !== uiOrigin) return false;
      const c = cookieOf(req);
      return !!c && [...sessions].some(s => same(s, c));
    },
    checkExt(req) {
      if (!checkHost(req) || req.headers.origin !== extOrigin) return false;
      const t = new URL(req.url, uiOrigin).searchParams.get('token');
      return same(t, extToken);
    },
    setExtToken(t) { extToken = t; },
  };
}

function loadOrCreateExtToken(file) {
  if (fs.existsSync(file)) { const t = fs.readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{48}$/.test(t)) return t; }
  return resetExtToken(file);
}
function resetExtToken(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = rand(24); fs.writeFileSync(file, t, { mode: 0o600 }); return t;
}

module.exports = { createAuth, loadOrCreateExtToken, resetExtToken };
