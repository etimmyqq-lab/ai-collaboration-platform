// Muse 頁面邏輯（content script 與 node 測試共用）：選擇器、完成狀態機、DOM→Markdown、快照。
(function (root) {
  const ADAPTER = 
{
    "url": "https://www.meta.ai/",
    "newChatUrl": "https://www.meta.ai/",
    "input": [
      "[data-testid=composer-input][contenteditable=true]",
      "[data-lexical-editor=true]"
    ],
    "sendButton": [
      "[data-testid=composer-send-button]"
    ],
    "userMessage": [
      "[data-message-role=user]"
    ],
    "reply": [
      "[data-testid=assistant-message]",
      "[data-message-role=assistant]"
    ],
    "generating": [
      "[data-testid=composer-stop-button]"
    ],
    "done": [
      "button[aria-label='對這則回覆按讚']:not([disabled])",
      "button[aria-label='Like this response']:not([disabled])"
    ],
    "copyButton": [],
    "thinkingExclude": [
      ".sr-only",
      "button",
      "img"
    ],
    "errors": {
      "challenge": {
        "selectors": [
          "iframe[src*='challenges.cloudflare.com']"
        ],
        "text": [
          "驗證您是人類",
          "Verify you are human"
        ],
        "titles": [
          "請稍候",
          "Just a moment"
        ]
      },
      "quota": {
        "selectors": [],
        "text": [
          "已達到上限",
          "reached your limit"
        ]
      },
      "login": {
        "urlIncludes": [
          "/login"
        ],
        "selectors": []
      },
      "error": {
        "selectors": [],
        "text": [
          "發生錯誤",
          "Something went wrong"
        ]
      }
    },
    "maxChars": 30000,
    "activateWhenEmpty": true
  };

  // ---- 完成判定（移植自舊版 ai-council 的 completion.js）：sending → delivered → generating → done | error
  const DEFAULT_CFG = { stableMs: 3000, deliverMs: 15000, timeoutMs: 300000 };
  function initialState(baseline, now) { return { phase: 'sending', baseline, t0: now, lastText: null, lastChange: now }; }
  function step(state, snap, now, cfg = {}) {
    const c = { ...DEFAULT_CFG, ...cfg };
    if (state.phase === 'done' || state.phase === 'error') return state;
    const s = { ...state };
    const fail = (kind, detail = '') => ({ ...s, phase: 'error', error: { kind, detail } });
    if (snap.errorKind) return fail(snap.errorKind);
    if (s.phase === 'sending') {
      if (snap.userCount > s.baseline.userCount) s.phase = 'delivered';
      else if (now - s.t0 > c.deliverMs) return fail('undelivered', '網站沒有出現這則訊息');
      else return s;
    }
    const newReply = snap.replyCount > s.baseline.replyCount;
    if (s.phase === 'delivered' && (newReply || snap.generating)) s.phase = 'generating';
    if (snap.lastText !== s.lastText) { s.lastText = snap.lastText; s.lastChange = now; }
    if (s.phase === 'generating' && newReply && !snap.generating && (snap.doneMarker || snap.sendReady)
        && snap.lastText.trim() && now - s.lastChange >= c.stableMs) return { ...s, phase: 'done', text: snap.lastText };
    if (now - s.t0 > c.timeoutMs) {
      if (newReply && !snap.generating && !snap.lastText.trim()) return fail('empty', '回答是空的');
      return fail('timeout', `超過 ${Math.round(c.timeoutMs / 1000)} 秒`);
    }
    return s;
  }

  const fitText = (text, max = ADAPTER.maxChars) => {
    if (text.length <= max) return text;
    const note = '\n\n（以下因長度上限截斷）';
    return text.slice(0, max - note.length) + note;
  };

  // ---- 頁面工具（需要 DOM）
  const q = (sels, r) => { for (const s of sels || []) { try { const n = (r || document).querySelectorAll(s); if (n.length) return [...n]; } catch (e) { /* 無效選擇器 */ } } return []; };
  const vis = n => !!(n.offsetParent || n.getClientRects().length) && !n.hidden;
  function errorKind(doc = document, loc = location) {
    const E = ADAPTER.errors || {};
    if ((E.login?.urlIncludes || []).some(u => loc.href.includes(u))) return 'login';
    const regions = [...doc.querySelectorAll('[role=alert],[role=dialog],[role=alertdialog],[data-testid*=error],.toast')].filter(vis).map(n => n.innerText).join('\n');
    for (const k of ['challenge', 'quota', 'error']) {
      if (q(E[k]?.selectors, doc).some(vis)) return k;
      if ((E[k]?.titles || []).some(t => doc.title.includes(t))) return k;
      if ((E[k]?.text || []).some(t => regions.includes(t))) return k;
    }
    return null;
  }
  const domToMarkdown = function domToMarkdown(root) {
    const inline = n => {
      if (n.nodeType === 3) return n.nodeValue;
      if (n.nodeType !== 1) return '';
      const t = n.tagName, kids = () => [...n.childNodes].map(inline).join('');
      if (t === 'BR') return '\n';
      if (t === 'STRONG' || t === 'B') return `**${kids()}**`;
      if (t === 'EM' || t === 'I') return `*${kids()}*`;
      if (t === 'CODE') return '`' + n.textContent + '`';
      if (t === 'A') return `[${kids()}](${n.getAttribute('href') || ''})`;
      if (t === 'BUTTON' || t === 'svg' || t === 'SVG') return '';
      if (/^(P|DIV|UL|OL|PRE|TABLE|H[1-6]|BLOCKQUOTE|HR|SECTION|ARTICLE)$/.test(t)) return block(n, 0);
      return kids(); // SPAN 等其他行內元素
    };
    const LABEL = /^[A-Za-z][\w#+.-]{0,15}$/;
    const isLabel = el => el.nodeType === 1 && /^(DIV|SPAN)$/.test(el.tagName) && !el.querySelector('pre,code') && LABEL.test(el.textContent.trim());
    const preOf = el => el && el.nodeType === 1 ? (el.tagName === 'PRE' ? el : el.querySelector('pre')) : null;
    const block = (n, depth) => {
      if (n.nodeType === 3) return n.nodeValue;
      if (n.nodeType !== 1) return '';
      const t = n.tagName;
      // 程式碼區塊上方的語言標籤（例如 <div>javascript</div><pre>）：當作 fence 語言並略過
      const kids = () => [...n.childNodes].map(c => {
        if (isLabel(c)) { const pre = preOf(c.nextElementSibling); if (pre) { pre.__lang = c.textContent.trim(); return ''; } }
        return block(c, depth);
      }).join('');
      if (/^H[1-6]$/.test(t)) return `\n\n${'#'.repeat(+t[1])} ${[...n.childNodes].map(inline).join('').trim()}\n\n`;
      if (t === 'P') return `\n\n${[...n.childNodes].map(inline).join('').trim()}\n\n`;
      if (t === 'PRE') {
        const code = n.querySelector('code') || n;
        const inner = [...n.querySelectorAll('div,span')].find(isLabel);
        const lang = (((code.className || '').match(/language-([\w+-]+)/) || [])[1] || n.__lang || (inner && inner.textContent.trim()) || '').toLowerCase();
        return `\n\n\`\`\`${lang}\n${code.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`;
      }
      if (t === 'UL' || t === 'OL') {
        let i = 1;
        const items = [...n.children].filter(c => c.tagName === 'LI').map(li => {
          const mark = t === 'OL' ? `${i++}.` : '-';
          const own = [...li.childNodes].filter(c => !(c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName))).map(inline).join('').trim();
          const nested = [...li.children].filter(c => /^(UL|OL)$/.test(c.tagName)).map(c => block(c, depth + 1)).join('');
          return `${'  '.repeat(depth)}${mark} ${own}\n${nested}`;
        }).join('');
        return depth ? items : `\n\n${items}\n`;
      }
      if (t === 'TABLE') {
        const rows = [...n.querySelectorAll('tr')].map(tr => [...tr.children].map(td => [...td.childNodes].map(inline).join('').trim().replace(/\|/g, '\\|')));
        if (!rows.length) return '';
        const head = `| ${rows[0].join(' | ')} |\n| ${rows[0].map(() => '---').join(' | ')} |\n`;
        return `\n\n${head}${rows.slice(1).map(r => `| ${r.join(' | ')} |\n`).join('')}\n`;
      }
      if (t === 'BLOCKQUOTE') return `\n\n${kids().trim().split('\n').map(l => '> ' + l).join('\n')}\n\n`;
      if (t === 'HR') return '\n\n---\n\n';
      if (t === 'BUTTON' || t === 'SCRIPT' || t === 'STYLE' || t === 'svg' || t === 'SVG') return '';
      if (/^(STRONG|B|EM|I|CODE|A|BR|SPAN)$/.test(t)) return inline(n);
      return kids();
    };
    return block(root, 0).replace(/\n{3,}/g, '\n\n').trim();
  };
  function buildSnapshot(doc = document) {
    const A = ADAPTER, replies = q(A.reply, doc), last = replies[replies.length - 1];
    let lastText = '', lastMarkdown = '';
    if (last) {
      const c = last.cloneNode(true);
      for (const s of A.thinkingExclude || []) c.querySelectorAll(s).forEach(e => e.remove());
      lastMarkdown = domToMarkdown(c); lastText = (c.textContent || '').trim();
    }
    const send = q(A.sendButton, doc)[0];
    return { userCount: q(A.userMessage, doc).length, replyCount: replies.length, lastText, lastMarkdown,
      generating: q(A.generating, doc).some(vis), doneMarker: replies.length > 0 && q(A.done, doc).length >= replies.length,
      sendReady: !!send && !send.disabled && send.getAttribute('aria-disabled') !== 'true', errorKind: errorKind(doc) };
  }

  const api = { ADAPTER, DEFAULT_CFG, initialState, step, fitText, q, vis, errorKind, domToMarkdown, buildSnapshot };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.MuseLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
