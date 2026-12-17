// 各席位啟動指令（寫成 .cmd 在 herdr pane 內執行；Windows 會剝掉參數裡的雙引號，所以 TOML 用單引號）
const fs = require('node:fs');
const fwd = p => p.replace(/\\/g, '/');

const coordinatorCmd = ({ mcpJsonPath, rulesPath }) =>
  `claude --mcp-config "${mcpJsonPath}" --strict-mcp-config --tools "" --no-chrome --allowedTools "mcp__council__*" --append-system-prompt-file "${rulesPath}"`;
// addDir：多人同時寫程式時，worktree 的 git 資料和整合用的主專案都在自己的資料夾外面
const claudeMemberCmd = ({ mcpJsonPath, rulesPath, addDir }) =>
  `claude --mcp-config "${mcpJsonPath}" --allowedTools "mcp__council__*" --append-system-prompt-file "${rulesPath}"${addDir ? ` --add-dir "${addDir}"` : ''}`;
function codexCmd({ mcpPath, cred, port, addDir }) {
  const args = [fwd(mcpPath), '--seat', 'codex', '--cred', cred, '--port', String(port)].map(a => `'${a}'`).join(',');
  // 不用 --add-dir：還沒信任的資料夾裡 Codex 是唯讀，帶 --add-dir 會直接退出（實測）；改用設定，唯讀時只是不生效
  return `codex -c mcp_servers.council.command='node' -c mcp_servers.council.args=[${args}]${addDir ? ` -c sandbox_workspace_write.writable_roots=['${fwd(addDir)}']` : ''}`;
}
const agyMcpAddArgs = ({ mcpPath, port }) => ['mcp', 'add', 'council', 'node', '--', fwd(mcpPath), '--seat', 'agt', '--port', String(port)];
const agyCmd = () => 'agy';

function writeCmd(file, line) { fs.writeFileSync(file, `@echo off\r\n${line}\r\n`); }
function writeMcpJson(file, { mcpPath, seat, cred, port }) {
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { council: { type: 'stdio', command: 'node', args: [mcpPath, '--seat', seat, '--cred', cred, '--port', String(port)] } } }, null, 2));
}

module.exports = { coordinatorCmd, claudeMemberCmd, codexCmd, agyMcpAddArgs, agyCmd, writeCmd, writeMcpJson };
