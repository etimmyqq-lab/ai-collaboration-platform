// meta.ai 分頁內：收到任務就貼上送出，依狀態機判定回答完成後交回。
const M = globalThis.MuseLogic, A = M.ADAPTER;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let busy = false;

// 主持人代按：列出看得到的按鈕；真人驗證類一律不列、不按（Cloudflare 驗證框在跨網域 iframe，本來就碰不到）
const HUMAN_CHECK = /verif|captcha|human|robot|驗證|機器人/i;
const btnLabel = b => (b.getAttribute('aria-label') || b.innerText || b.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
let stamped = [];
chrome.runtime.onMessage.addListener((m, _s, respond) => {
  if (m.type === 'peek') {
    stamped = [...document.querySelectorAll('button, [role=button]')].filter(b => M.vis(b) && btnLabel(b) && !HUMAN_CHECK.test(btnLabel(b)));
    respond({ ok: true, buttons: stamped.map((b, i) => ({ id: i + 1, label: btnLabel(b) })), tail: (M.buildSnapshot().lastText || '').slice(-500) });
  } else if (m.type === 'click') {
    const b = stamped[Number(m.id) - 1];
    if (!b || !b.isConnected || HUMAN_CHECK.test(btnLabel(b)) || btnLabel(b) !== m.label) return respond({ ok: false, error: '找不到這個按鈕或文字已改變，請先重新 peek' });
    b.click(); respond({ ok: true });
  }
  if (m.type !== 'run') return;
  respond({ accepted: !busy });
  if (!busy) run(m).catch(e => chrome.runtime.sendMessage({ type: 'blocked', taskId: m.taskId, kind: 'error', detail: e.message }));
});

const inputEl = () => { const all = M.q(A.input); return all.find(M.vis) || all[0]; };
const inputLen = () => ((inputEl()?.innerText) || '').replace(/\s/g, '').length;

async function run({ taskId, text }) {
  busy = true;
  try {
    const kind0 = M.errorKind();
    if (kind0) return chrome.runtime.sendMessage({ type: 'blocked', taskId, kind: kind0 });
    let el;
    for (let i = 0; i < 20 && !(el = inputEl()); i++) await sleep(500);
    if (!el) return chrome.runtime.sendMessage({ type: 'blocked', taskId, kind: 'broken', detail: '找不到輸入框' });
    const body = M.fitText(text), want = Math.floor(body.replace(/\s/g, '').length * 0.9);
    const base = M.buildSnapshot();
    el.focus(); document.execCommand('selectAll');
    const dt = new DataTransfer(); dt.setData('text/plain', body);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(300);
    if (inputLen() < want) { el.focus(); document.execCommand('insertText', false, body); await sleep(300); }
    if (inputLen() < want) return chrome.runtime.sendMessage({ type: 'blocked', taskId, kind: 'broken', detail: '文字放不進輸入框' });
    const btn = M.q(A.sendButton)[0];
    if (!btn || btn.disabled) return chrome.runtime.sendMessage({ type: 'blocked', taskId, kind: 'broken', detail: '找不到送出按鈕' });
    btn.click();

    let st = M.initialState(base, Date.now()), snap = base, acked = false, activated = false;
    while (st.phase !== 'done' && st.phase !== 'error') {
      await sleep(500);
      snap = M.buildSnapshot();
      st = M.step(st, snap, Date.now());
      if (!acked && st.phase !== 'sending' && st.phase !== 'error') { acked = true; chrome.runtime.sendMessage({ type: 'ack', taskId }); }
      if (A.activateWhenEmpty && !activated && snap.replyCount > base.replyCount && !snap.generating && !snap.lastText.trim()) {
        activated = true; chrome.runtime.sendMessage({ type: 'activate' });
      }
    }
    if (st.phase === 'error') return chrome.runtime.sendMessage({ type: 'blocked', taskId, kind: st.error.kind, detail: st.error.detail });
    chrome.runtime.sendMessage({ type: 'reply', taskId, text: snap.lastMarkdown || snap.lastText });
  } finally { busy = false; }
}
