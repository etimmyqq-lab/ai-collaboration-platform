// 多人同時寫程式：每位寫程式的成員一個 git worktree（固定路徑、每場新分支），從主專案目前的 HEAD 開。
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { idOf } = require('./projects');
const { label } = require('./eventlog');

const raw = (cwd, args) => new Promise((resolve, reject) => execFile('git', args, { cwd, windowsHide: true, encoding: 'utf8' }, (e, out, err) => e ? reject(Object.assign(new Error(String(err || e.message).trim()), { git: true })) : resolve(out)));
const run = (cwd, args) => raw(cwd, args).then(s => s.trim());
const ok = (cwd, args) => run(cwd, args).then(() => true, () => false);
const BOT = ['-c', 'user.name=AI Collaboration Platform', '-c', 'user.email=council@localhost'];
// 平台自己的快照 commit：不跑使用者的 hook；使用者沒設 git 身分才用平台的
const commit = (cwd, msg) => run(cwd, ['commit', '-q', '--no-verify', '--allow-empty', '-m', msg]).catch(e => {
  if (!/user\.(name|email)|identity|tell me who you are/i.test(e.message)) throw e;
  return run(cwd, [...BOT, 'commit', '-q', '--no-verify', '--allow-empty', '-m', msg]);
});
const GITIGNORE = 'node_modules/\n.env\n.env.*\ndist/\nbuild/\n__pycache__/\n.venv/\n';
// 比對路徑要用真實路徑：資料夾可能經過 junction、subst 或 8.3 短檔名
const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const norm = p => real(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

async function prepareWorktrees({ cwd, seats, root, stamp }) {
  let initialized = false;
  // 只有「不是 git 專案」才 init；其他錯誤（safe.directory、沒裝 git…）照實回報，免得在別人的 repo 裡再開一個
  try { await run(cwd, ['rev-parse', '--show-toplevel']); }
  catch (e) { if (!/not a git repository/i.test(e.message)) throw e; await run(cwd, ['init', '-q']); initialized = true; }
  const repo = path.resolve(await run(cwd, ['rev-parse', '--show-toplevel']));
  const prefix = await run(cwd, ['rev-parse', '--show-prefix']);
  if (!(await ok(repo, ['rev-parse', '--verify', '-q', 'HEAD']))) { // 還沒有任何 commit：替它做第一個快照
    if (!fs.existsSync(path.join(repo, '.gitignore'))) fs.writeFileSync(path.join(repo, '.gitignore'), GITIGNORE);
    await run(repo, ['add', '-A']);
    await commit(repo, 'council: 初始快照');
    initialized = true;
  }
  const dirty = (await raw(repo, ['status', '--porcelain'])).split('\n').filter(Boolean);
  if (dirty.length) {
    const files = dirty.slice(0, 5).map(l => l.slice(3)).join('、');
    throw new Error(`工作目錄有還沒 commit 的變更（${files}${dirty.length > 5 ? '…' : ''}）。多人同時寫程式會從最新的 commit 開分支，請先 commit 或 stash 再開始。`);
  }
  const base = await run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (base === 'HEAD') throw new Error('主專案目前不在任何分支上（detached HEAD），請先切到一個分支。');

  const listed = (await run(repo, ['worktree', 'list', '--porcelain'])).split('\n').filter(l => l.startsWith('worktree ')).map(l => norm(l.slice(9)));
  const out = {};
  for (const seat of seats) {
    const dir = path.join(root, idOf(repo), seat);
    if (listed.includes(norm(dir))) {
      if (await run(dir, ['status', '--porcelain']).catch(() => '')) { // 上一場沒 commit 的東西：留在它自己的分支上
        await run(dir, ['add', '-A']);
        await commit(dir, 'council: 自動保存上一場未提交的變更');
      }
      // 先確定資料夾沒被占用（上一場的終端機還停在裡面時 Windows 會鎖住），再請 git 移除；免得刪到一半
      const probe = `${dir}.council-move`;
      try { fs.renameSync(dir, probe); fs.renameSync(probe, dir); }
      catch { throw new Error(`${label(seat)} 上一場的資料夾還在使用中（${dir}）。請關閉停在那裡的終端機或程式後再開始。`); }
      await run(repo, ['worktree', 'remove', '--force', dir]);
    } else if (fs.existsSync(dir)) {
      // 不是這個 repo 登記的 worktree：只有空殼（沒有 .git）才清掉，其他一律不刪
      if (fs.existsSync(path.join(dir, '.git'))) throw new Error(`${dir} 看起來是別的 git 資料夾，平台不會刪除它；請手動處理後再開始。`);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    await run(repo, ['worktree', 'prune']);
    let branch = `council/${stamp}-${seat}`;
    for (let i = 2; await ok(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]); i++) branch = `council/${stamp}-${i}-${seat}`;
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await run(repo, ['worktree', 'add', '-q', '-b', branch, dir, 'HEAD']);
    const cwd2 = path.join(dir, prefix);
    fs.mkdirSync(cwd2, { recursive: true }); // 子資料夾是空的或只有被忽略的檔案時，worktree 裡不會有它
    out[seat] = { branch, dir, cwd: cwd2 };
  }
  return { repo, base, initialized, seats: out };
}

module.exports = { prepareWorktrees };
