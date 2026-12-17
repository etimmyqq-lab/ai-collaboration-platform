#!/usr/bin/env node
// council MCP 轉接器（stdio，NDJSON JSON-RPC）：每個 CLI 席位一份，把工具呼叫轉給本機後端 /bus。
// 用法：node council-mcp.js --seat <seat> [--cred <cred>] --port <port>
// stdout 只放協定訊息；診斷一律寫 stderr。
const arg = k => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const seat = arg('seat'), cred = arg('cred') ?? null, port = arg('port') ?? '5300';
const paneId = process.env.HERDR_PANE_ID ?? null;
const socketPath = process.env.HERDR_SOCKET_PATH ?? null; // 用來確認是 council session 的 pane
const base = `http://127.0.0.1:${port}`;

const send = o => process.stdout.write(JSON.stringify(o) + '\n');
const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

async function bus(route, body) {
  const r = await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cred, seat, paneId, socketPath, ...body }), signal: AbortSignal.timeout(30000) });
  return r.json();
}

async function handle(m) {
  if (m.id === undefined || m.id === null) return; // 通知不回
  try {
    switch (m.method) {
      case 'initialize':
        return ok(m.id, { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'council', version: '1.0.0' } });
      case 'ping': return ok(m.id, {});
      case 'tools/list': {
        const r = await bus('/bus/tools', {}).catch(e => { process.stderr.write(`council: ${e.message}\n`); return { tools: [] }; });
        return ok(m.id, { tools: r.tools ?? [] });
      }
      case 'tools/call': {
        const r = await bus('/bus/call', { tool: m.params?.name, args: m.params?.arguments ?? {} })
          .catch(e => ({ ok: false, error: `協作後端連不上：${e.message}` }));
        return ok(m.id, r.ok ? text(r.text ?? '') : text(r.error ?? '未知錯誤', true));
      }
      default:
        return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
    }
  } catch (e) {
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(m);
  }
});
