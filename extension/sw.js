// 背景：連協作後端 ws，管 meta.ai 分頁，把任務交給 content script，回答轉回後端。
const DEF = { port: 5300, token: '', museUrl: 'https://www.meta.ai/', heartbeatMs: 20000 };
let ws, beat, cfg = DEF, outbox = [];
const sess = chrome.storage.session;

async function connect() {
  cfg = { ...DEF, ...(await chrome.storage.local.get(Object.keys(DEF))) };
  if (!cfg.token) return;
  try { ws?.close(); } catch (e) { /* 舊連線 */ }
  const sock = new WebSocket(`ws://127.0.0.1:${cfg.port}/muse?token=${encodeURIComponent(cfg.token)}`);
  ws = sock;
  sock.onopen = () => {
    sock.send(JSON.stringify({ type: 'hello' }));
    for (const m of outbox.splice(0)) sock.send(JSON.stringify(m));
    clearInterval(beat); beat = setInterval(() => sock.readyState === 1 && sock.send(JSON.stringify({ type: 'ping' })), cfg.heartbeatMs);
  };
  sock.onmessage = e => {
    const m = JSON.parse(e.data);
    onServer(m).catch(err => {
      if (m.reqId) toServer({ type: 'result', reqId: m.reqId, ok: false, error: err.message });
      else if (m.taskId) toServer({ type: 'blocked', taskId: m.taskId, kind: 'error', detail: err.message });
    });
  };
  sock.onclose = () => { clearInterval(beat); if (ws === sock) setTimeout(connect, 3000); };
}
const toServer = m => (ws?.readyState === 1 ? ws.send(JSON.stringify(m)) : outbox.push(m));

async function museTab(create) {
  const { tabId } = await sess.get('tabId');
  if (tabId != null) { try { return await chrome.tabs.get(tabId); } catch (e) { /* 分頁已關 */ } }
  if (!create) return null;
  // 建議放獨立視窗：背景分頁有時不畫回答文字
  const win = await chrome.windows.create({ url: cfg.museUrl, focused: false });
  const tab = win.tabs[0];
  await sess.set({ tabId: tab.id });
  return tab;
}
async function waitLoaded(tabId) {
  for (let i = 0; i < 60; i++) { const t = await chrome.tabs.get(tabId); if (t.status === 'complete') return; await new Promise(r => setTimeout(r, 500)); }
}
async function toTab(tabId, msg) {
  for (let i = 0; i < 20; i++) { // content script 可能還沒載入
    try { return await chrome.tabs.sendMessage(tabId, msg); } catch (e) { await new Promise(r => setTimeout(r, 500)); }
  }
  throw new Error('meta.ai 分頁沒有回應');
}

async function onServer(m) {
  if (m.type === 'new-chat') {
    const tab = await museTab(true);
    await chrome.tabs.update(tab.id, { url: cfg.museUrl, autoDiscardable: false });
    await sess.set({ done: [] });
  } else if (m.type === 'peek' || m.type === 'click') { // 主持人看／按 meta.ai 頁面
    const tab = await museTab(false);
    if (!tab) return toServer({ type: 'result', reqId: m.reqId, ok: false, error: '沒有開著的 meta.ai 分頁' });
    const r = await toTab(tab.id, { type: m.type, id: m.id, label: m.label });
    toServer({ type: 'result', reqId: m.reqId, ...(r ?? { ok: false, error: '請重新整理 meta.ai 分頁' }) });
  } else if (m.type === 'task') {
    const { done = [] } = await sess.get('done');
    if (done.includes(m.taskId)) return toServer({ type: 'ack', taskId: m.taskId, duplicate: true }); // 去重
    await sess.set({ done: [...done, m.taskId] });
    const tab = await museTab(true);
    await chrome.tabs.update(tab.id, { autoDiscardable: false });
    await waitLoaded(tab.id);
    const r = await toTab(tab.id, { type: 'run', taskId: m.taskId, text: m.text });
    if (!r?.accepted) toServer({ type: 'blocked', taskId: m.taskId, kind: 'busy', detail: 'meta.ai 分頁正在處理上一題' });
  }
}

chrome.runtime.onMessage.addListener((m, sender) => {
  if (m.type === 'activate' && sender.tab) { // 完成但沒畫字：叫到前面一次
    chrome.tabs.update(sender.tab.id, { active: true }); chrome.windows.update(sender.tab.windowId, { focused: true });
  } else if (['ack', 'reply', 'blocked'].includes(m.type)) toServer(m);
});
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local') connect(); });
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
