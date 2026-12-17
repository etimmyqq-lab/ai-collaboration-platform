const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const L = require('../src/herdr/launch');
const MCP = 'D:\\apps\\council-web\\src\\mcp\\council-mcp.js';

test('codex cmd uses single-quoted TOML and forward slashes', () => {
  const line = L.codexCmd({ mcpPath: MCP, cred: 'abc123', port: 5300 });
  assert.match(line, /^codex /);
  assert.ok(line.includes("-c mcp_servers.council.command='node'"));
  assert.ok(line.includes("-c mcp_servers.council.args=['D:/apps/council-web/src/mcp/council-mcp.js','--seat','codex','--cred','abc123','--port','5300']"));
  assert.ok(!line.includes('"'));
});
test('coordinator cmd uses --tools "" strict mcp and allowedTools mcp__council__*', () => {
  const line = L.coordinatorCmd({ mcpJsonPath: 'C:\\d\\coordinator.json', rulesPath: 'C:\\d\\coordinator-rules.md' });
  assert.match(line, /^claude /);
  for (const s of ['--mcp-config "C:\\d\\coordinator.json"', '--strict-mcp-config', '--tools ""', '--no-chrome', '--allowedTools "mcp__council__*"', '--append-system-prompt-file "C:\\d\\coordinator-rules.md"']) assert.ok(line.includes(s), s);
});
test('member claude cmd keeps default tools', () => {
  const line = L.claudeMemberCmd({ mcpJsonPath: 'C:\\d\\claude.json', rulesPath: 'C:\\d\\claude-rules.md' });
  assert.ok(line.includes('--append-system-prompt-file "C:\\d\\claude-rules.md"'));
  assert.ok(line.includes('--allowedTools "mcp__council__*"')); assert.ok(!line.includes('--tools'));
  assert.ok(!line.includes('--strict-mcp-config'));
});
test('agy mcp add args register council with seat agt and no cred', () => {
  assert.deepEqual(L.agyMcpAddArgs({ mcpPath: MCP, port: 5300 }), ['mcp', 'add', 'council', 'node', '--', MCP.replace(/\\/g, '/'), '--seat', 'agt', '--port', '5300']);
});
test('cmd files use CRLF and mcp json has seat cred port args', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cweb-l-'));
  L.writeCmd(path.join(d, 'a.cmd'), 'codex -c x');
  assert.equal(fs.readFileSync(path.join(d, 'a.cmd'), 'utf8'), '@echo off\r\ncodex -c x\r\n');
  L.writeMcpJson(path.join(d, 'm.json'), { mcpPath: MCP, seat: 'coordinator', cred: 'c1', port: 5300 });
  const j = JSON.parse(fs.readFileSync(path.join(d, 'm.json'), 'utf8'));
  assert.deepEqual(j.mcpServers.council, { type: 'stdio', command: 'node', args: [MCP, '--seat', 'coordinator', '--cred', 'c1', '--port', '5300'] });
});
test('codex in build mode reaches the main repo via config, never --add-dir (it exits in an untrusted folder)', () => {
  const line = L.codexCmd({ mcpPath: 'C:\\m\\council-mcp.js', cred: 'c', port: 1, addDir: 'D:\\work\\demo' });
  assert.ok(!line.includes('--add-dir'));
  assert.ok(line.includes("-c sandbox_workspace_write.writable_roots=['D:/work/demo']"), line);
});
