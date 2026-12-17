// 假 herdr：記錄 argv/env 到 FAKE_HERDR_LOG，依指令回 JSON。狀態存在 FAKE_HERDR_STATE（json 檔）。
const fs = require('node:fs');
const LOG = process.env.FAKE_HERDR_LOG, STATE = process.env.FAKE_HERDR_STATE;
const argv = process.argv.slice(2);
if (LOG) fs.appendFileSync(LOG, JSON.stringify({ argv, herdrEnv: Object.keys(process.env).filter(k => /^HERDR/i.test(k)) }) + '\n');
const st = STATE && fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { panes: ['w1:p1'], agents: [], next: 2, polls: 0 };
const save = () => STATE && fs.writeFileSync(STATE, JSON.stringify(st));
const out = (id, result) => { console.log(JSON.stringify({ id, result })); save(); process.exit(0); };
const fail = (id, code) => { console.error(JSON.stringify({ id, error: { code, message: code } })); save(); process.exit(1); };
const a = argv.slice(argv[0] === '--session' ? 2 : 0);
const [g, c] = a;
if (g === 'pane' && c === 'list') out('cli:pane:list', { panes: st.panes.map(p => ({ pane_id: p, terminal_id: `t-${p}`, focused: p === st.focused })) });
if (g === 'pane' && c === 'split') { const p = `w1:p${st.next++}`; st.panes.push(p); out('cli:pane:split', { pane: { pane_id: p } }); }
if (g === 'pane' && c === 'run') { const pane = a[2], line = a[3]; const kind = /codex/.test(line) ? 'codex' : /agy/.test(line) ? 'agy' : 'claude';
  st.agents.push({ agent: kind, pane_id: pane, agent_status: 'idle', name: null, appearAfter: st.polls + 1 }); out('cli:pane:run', {}); }
if (g === 'agent' && c === 'list') { st.polls++; out('cli:agent:list', { agents: st.agents.filter(x => st.polls > x.appearAfter).map(({ appearAfter, ...x }) => x) }); }
if (g === 'agent' && c === 'rename') { const x = st.agents.find(k => k.pane_id === a[2] || k.name === a[2]); if (!x) fail('cli:agent:rename', 'agent_not_found'); x.name = a[3]; out('cli:agent:rename', { agent: x }); }
if (g === 'agent' && c === 'prompt') {
  const x = st.agents.find(k => k.name === a[2]); if (!x) fail('cli:agent:prompt', 'agent_not_found');
  if (x.agent_status === 'blocked') fail('cli:agent:prompt', 'agent_blocked');
  if (process.env.FAKE_HERDR_STALL) fail('cli:agent:prompt', 'agent_prompt_stalled');
  out('cli:agent:prompt', { agent: { ...x, agent_status: 'idle' } });
}
if (g === 'pane' && c === 'read') { process.stdout.write(`fake screen ${a[2]}`); process.exit(0); }
if (g === 'pane' && c === 'send-keys') out('cli:pane:send_keys', {});
if (g === 'terminal' && c === 'session' && a[2] === 'control') { // 每行 JSON：輸出 bytes(base64)；stdin 每行記錄並回顯
  const say = t => process.stdout.write(JSON.stringify({ bytes: Buffer.from(t).toString('base64') }) + '\n');
  say(`fake term ${a[3]}\r\n`);
  let buf = ''; process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (LOG) fs.appendFileSync(LOG, JSON.stringify({ stdin: line }) + '\n');
    try { const m = JSON.parse(line); if (m.type === 'terminal.input') say('echo:' + Buffer.from(m.bytes, 'base64').toString()); } catch {} } });
  process.stdin.on('end', () => process.exit(0));
} else if (g === 'session' && c === 'attach') { console.log('（假流程模式：沒有真的 herdr 終端機）'); setInterval(() => {}, 1 << 30); }
if (g === 'session' && c === 'stop') out('cli:session:stop', {});
if (g === 'session' && c === 'delete') { Object.assign(st, { panes: ['w1:p1'], agents: [], next: 2 }); out('cli:session:delete', {}); }
if (!(g === 'session' && c === 'attach') && !(g === 'terminal' && c === 'session')) fail('cli:unknown', 'unknown_command');
