const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { prepareWorktrees } = require('../src/core/worktrees');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-wt-')));

test('plain folder: git init with default .gitignore, one worktree+branch per seat', async () => {
  const proj = tmp(), root = tmp();
  fs.writeFileSync(path.join(proj, 'a.txt'), 'hi');
  const r = await prepareWorktrees({ cwd: proj, seats: ['claude', 'codex'], root, stamp: '20261215-1200' });
  assert.equal(r.initialized, true);
  assert.match(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8'), /node_modules/);
  assert.equal(git(proj, 'status', '--porcelain'), '');
  assert.equal(r.repo, proj);
  for (const s of ['claude', 'codex']) {
    const w = r.seats[s];
    assert.equal(w.branch, `council/20261215-1200-${s}`);
    assert.ok(fs.existsSync(path.join(w.cwd, 'a.txt')), s);
    assert.equal(git(w.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), w.branch);
  }
  assert.ok(r.base && r.base !== 'HEAD');
});

test('dirty repo is refused', async () => {
  const proj = tmp(), root = tmp();
  git(proj, 'init', '-q'); fs.writeFileSync(path.join(proj, 'x'), '1'); git(proj, 'add', '-A'); git(proj, 'commit', '-qm', 'i');
  fs.writeFileSync(path.join(proj, 'x'), '2');
  await assert.rejects(prepareWorktrees({ cwd: proj, seats: ['claude'], root, stamp: 's' }), /commit/);
});

test('next session: old worktree uncommitted work is saved on its branch, then recreated fresh', async () => {
  const proj = tmp(), root = tmp();
  git(proj, 'init', '-q'); fs.writeFileSync(path.join(proj, 'x'), '1'); git(proj, 'add', '-A'); git(proj, 'commit', '-qm', 'i');
  const r1 = await prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 's1' });
  fs.writeFileSync(path.join(r1.seats.codex.cwd, 'half.txt'), 'wip');
  const r2 = await prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 's2' });
  assert.equal(r2.seats.codex.cwd, r1.seats.codex.cwd, 'stable path (folder trust asked once)');
  assert.ok(!fs.existsSync(path.join(r2.seats.codex.cwd, 'half.txt')));
  assert.match(git(proj, 'show', 'council/s1-codex:half.txt'), /wip/);
});

test('cwd inside a repo maps to the same subfolder in each worktree', async () => {
  const proj = tmp(), root = tmp();
  fs.mkdirSync(path.join(proj, 'app'));
  git(proj, 'init', '-q'); fs.writeFileSync(path.join(proj, 'app', 'y'), '1'); git(proj, 'add', '-A'); git(proj, 'commit', '-qm', 'i');
  const r = await prepareWorktrees({ cwd: path.join(proj, 'app'), seats: ['agt'], root, stamp: 's' });
  assert.equal(r.repo, proj);
  assert.ok(fs.existsSync(path.join(r.seats.agt.cwd, 'y')));
});

const repoWith = files => { const p = tmp(); git(p, 'init', '-q'); for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(p, f)), { recursive: true }); fs.writeFileSync(path.join(p, f), c); } git(p, 'add', '-A'); git(p, 'commit', '-qm', 'i'); return p; };

test('old worktree still in use (a shell sitting in it): clear error, files untouched', async () => {
  const proj = repoWith({ 'sub/a.txt': '1' }), root = tmp();
  const r1 = await prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 'u1' });
  const holder = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: r1.seats.codex.dir });
  try {
    await new Promise(r => setTimeout(r, 300));
    await assert.rejects(prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 'u2' }), /使用中|關閉/);
    assert.ok(fs.existsSync(path.join(r1.seats.codex.dir, 'sub', 'a.txt')), 'files survive');
  } finally { holder.kill(); }
  await new Promise(r => setTimeout(r, 300));
  const r3 = await prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 'u3' });
  assert.ok(fs.existsSync(path.join(r3.seats.codex.dir, 'sub', 'a.txt')), 'recovers once released');
});

test('worktree root behind a junction: leftovers are still saved, never rm -rf', async () => {
  const proj = repoWith({ x: '1' }), real = tmp(), link = path.join(tmp(), 'J');
  fs.symlinkSync(real, link, 'junction');
  const r1 = await prepareWorktrees({ cwd: proj, seats: ['agt'], root: link, stamp: 'j1' });
  fs.writeFileSync(path.join(r1.seats.agt.dir, 'unsaved.txt'), 'keep');
  await prepareWorktrees({ cwd: proj, seats: ['agt'], root: link, stamp: 'j2' });
  assert.match(git(proj, 'show', 'council/j1-agt:unsaved.txt'), /keep/);
});

test('dirty error names files correctly; empty cwd subfolder still exists in the worktree; same stamp twice does not collide', async () => {
  const proj = repoWith({ 'sub/a.txt': '1' }), root = tmp();
  fs.writeFileSync(path.join(proj, 'sub', 'a.txt'), '2');
  await assert.rejects(prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 's' }), /sub\/a\.txt/);
  git(proj, 'checkout', '--', '.');
  fs.mkdirSync(path.join(proj, 'empty'));
  const r = await prepareWorktrees({ cwd: path.join(proj, 'empty'), seats: ['codex'], root, stamp: 'same' });
  assert.ok(fs.existsSync(r.seats.codex.cwd));
  const r2 = await prepareWorktrees({ cwd: proj, seats: ['codex'], root, stamp: 'same' });
  assert.notEqual(r2.seats.codex.branch, r.seats.codex.branch);
});
