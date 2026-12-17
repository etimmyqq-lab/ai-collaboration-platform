// COUNCIL_FAKE=1：假 herdr＋假席位腳本，只給介面檢查用（主持人 assign → 成員 reply → finish）
const os = require('node:os'), path = require('node:path'), fs = require('node:fs');

function fakeOptions(settings) {
  const dir = path.join(os.tmpdir(), 'council-fake');
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  process.env.FAKE_HERDR_STATE = path.join(dir, 'herdr.json');
  return {
    settings: { ...settings, dataDir: dir, port: 5399, pollMs: 300 },
    herdrBin: process.execPath, herdrPrefix: [path.join(__dirname, '../../test/fixtures/fake-herdr.js')], ensureAgyMcp: async () => {},
  };
}

function attachFakeSeats(app) {
  const { board, runtime } = app;
  const later = (ms, fn) => setTimeout(() => { if (board.active) fn(); }, ms);
  board.on('wake', ({ seat }) => later(800, () => {
    const call = (tool, args) => board.call(runtime.creds[seat], tool, args);
    const inbox = call('inbox').text;
    if (seat !== 'coordinator') return later(1200, () => call('reply', { text: `${seat} 的意見：${inbox.split('\n')[1] ?? ''} 看起來可以，建議補上錯誤處理與測試。` }));
    const waves = board.snapshot().tasks.length;
    if (!waves) call('assign', { tasks: board.members.map(to => ({ to, task: `請從你的角度審查：${board.task}` })) });
    else later(800, () => call('finish', { memory: `（假流程）已審查：${board.task.split('\n')[0]}；待辦：補錯誤處理與測試`, conclusion: `整體可行。\n- 各成員都同意方向\n- 待辦：補錯誤處理與測試\n（假流程，共 ${waves} 筆任務）` }));
  }));
}

module.exports = { fakeOptions, attachFakeSeats };
