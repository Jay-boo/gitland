// Split into commits (src/split/splitCommits.pure.ts).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { unitsFromDiff, patchFor, parseGroups, applyPlan } = require('../../out/unit/splitCommits.js');

const diff = [
  'diff --git a/src/a.py b/src/a.py',
  'index 1111111..2222222 100644',
  '--- a/src/a.py',
  '+++ b/src/a.py',
  '@@ -1,3 +1,3 @@ def load():',
  ' x = 1',
  '-y = 2',
  '+y = 3',
  ' z = 4',
  '@@ -20,2 +20,3 @@ def save():',
  ' a = 1',
  '+b = 2',
  ' c = 3',
  'diff --git a/new.md b/new.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/new.md',
  '@@ -0,0 +1 @@',
  '+hello',
  'diff --git a/old.txt b/renamed.txt',
  'similarity index 100%',
  'rename from old.txt',
  'rename to renamed.txt',
  '',
].join('\n');

test('unitsFromDiff: a unit per hunk of a modified file, one whole unit for new / renamed files', () => {
  const u = unitsFromDiff(diff);
  assert.deepStrictEqual(
    u.map((x) => [x.id, x.path, x.whole, x.added, x.deleted, x.label]),
    [
      ['U1', 'src/a.py', false, 1, 1, 'def load():'],
      ['U2', 'src/a.py', false, 1, 0, 'def save():'],
      ['U3', 'new.md', true, 1, 0, 'new file'],
      ['U4', 'renamed.txt', true, 0, 0, 'renamed from old.txt'],
    ],
  );
});

test('patchFor: one file header, its chosen hunks in order', () => {
  const u = unitsFromDiff(diff);
  const p = patchFor([u[1], u[2]]);
  assert.ok(p.startsWith('diff --git a/src/a.py b/src/a.py\nindex 1111111..2222222 100644\n--- a/src/a.py\n+++ b/src/a.py\n@@ -20,2 +20,3 @@'));
  assert.ok(!p.includes('y = 3'));
  assert.ok(p.includes('+++ b/new.md\n@@ -0,0 +1 @@\n+hello'));
  assert.ok(p.endsWith('\n'));
});

test('parseGroups: commits in order, unknown and repeated ids dropped, forgotten ones in "Other changes"', () => {
  const ids = ['U1', 'U2', 'U3', 'U4'];
  const text = ['Here you go:', 'COMMIT U3 :: docs: add new.md', '- COMMIT U1, U9 , U3 :: fix: load uses y = 3', 'COMMIT U2:: feat: save b', 'COMMIT U5 :: nothing'].join('\n');
  assert.deepStrictEqual(parseGroups(text, ids, true), [
    { message: 'docs: add new.md', ids: ['U3'] },
    { message: 'fix: load uses y = 3', ids: ['U1'] },
    { message: 'feat: save b', ids: ['U2'] },
    { message: 'Other changes', ids: ['U4'] },
  ]);
  // While streaming: the unfinished last line waits, nothing is added for the forgotten ones.
  assert.deepStrictEqual(parseGroups('COMMIT U1 :: a\nCOMMIT U2 :: b', ids, false), [{ message: 'a', ids: ['U1'] }]);
});

test('applyPlan commits each group against a real repository and never touches the files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitland-split-'));
  const git = (args, input) => execFileSync('git', args, { cwd: dir, input: input ?? '', encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  git(['config', 'commit.gpgsign', 'false']);
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(dir, 'a.txt'), lines.join('\n') + '\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  // Two far-apart changes in a.txt, a new file, a change staged on purpose.
  const changed = [...lines];
  changed[1] = 'line 2 changed';
  changed[25] = 'line 26 changed';
  fs.writeFileSync(path.join(dir, 'a.txt'), changed.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'new\n');
  git(['add', 'b.txt']);
  const before = fs.readFileSync(path.join(dir, 'a.txt'), 'utf8');
  const units = unitsFromDiff(git(['diff', 'HEAD', '-M', '--binary', '--no-color']));
  assert.strictEqual(units.length, 3);
  const [top, bottom, file] = units;
  const done = await applyPlan(async (a, i) => git(a, i), [
    { message: 'second: bottom of a', units: [bottom] },
    { message: 'first: top of a and b', units: [top, file] },
  ]);
  assert.strictEqual(done, 2);
  assert.deepStrictEqual(git(['log', '--format=%s']).trim().split('\n'), ['first: top of a and b', 'second: bottom of a', 'init']);
  assert.match(git(['show', 'HEAD~1', '--stat', '--format=']), /a\.txt/);
  assert.doesNotMatch(git(['show', 'HEAD~1', '--format=']), /line 2 changed/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), before, 'working tree untouched');
  assert.strictEqual(git(['status', '--porcelain']).trim(), '', 'everything committed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('applyPlan stops at the failing commit and keeps the ones made', async () => {
  const calls = [];
  const git = async (args) => {
    calls.push(args[0]);
    if (args[0] === 'commit' && calls.filter((c) => c === 'commit').length === 2) throw new Error('hook refused');
    return args[0] === 'diff' ? 'src/a.py\0new.md\0' : args[0] === 'write-tree' || args[0] === 'rev-parse' ? 'T\n' : '';
  };
  const u = unitsFromDiff(diff);
  await assert.rejects(applyPlan(git, [{ message: 'a', units: [u[0]] }, { message: 'b', units: [u[1]] }, { message: 'c', units: [u[2]] }]), (e) => e.done === 1 && /hook refused/.test(e.message));
  assert.strictEqual(calls[calls.length - 1], 'reset', 'the index is put back to HEAD');
});

test('applyPlan keeps CRLF files intact (Windows line endings)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitland-split-'));
  const git = (args, input) => execFileSync('git', args, { cwd: dir, input: input ?? '', encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  git(['config', 'core.autocrlf', 'false']);
  git(['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'w.txt'), 'a\r\nb\r\nc\r\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  fs.writeFileSync(path.join(dir, 'w.txt'), 'a\r\nB\r\nc\r\n');
  const units = unitsFromDiff(git(['diff', 'HEAD', '--binary', '--no-color']));
  assert.strictEqual(await applyPlan(async (a, i) => git(a, i), [{ message: 'crlf', units }]), 1);
  assert.strictEqual(git(['show', 'HEAD:w.txt']), 'a\r\nB\r\nc\r\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('applyPlan commits binary files (the blank lines of a binary patch are kept)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitland-split-'));
  const git = (args, input) => execFileSync('git', args, { cwd: dir, input: input ?? '', encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  git(['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.from([0, 1, 2, 3, 255]));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'A\n');
  git(['add', '-N', 'b.bin']);
  const units = unitsFromDiff(git(['diff', 'HEAD', '--binary', '--no-color']));
  assert.deepStrictEqual(units.map((u) => u.path), ['a.txt', 'b.bin']);
  assert.strictEqual(await applyPlan(async (a, i) => git(a, i), [{ message: 'bin', units: [units[1]] }, { message: 'txt', units: [units[0]] }]), 2);
  assert.deepStrictEqual(git(['show', '--name-only', '--format=', 'HEAD~1']).trim(), 'b.bin');
  assert.deepStrictEqual([...Buffer.from(execFileSync('git', ['show', 'HEAD:b.bin'], { cwd: dir }))], [0, 1, 2, 3, 255]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('applyPlan stops when a file of the commit did not reach the index', async () => {
  const u = unitsFromDiff(diff);
  const git = async (args) => (args[0] === 'diff' ? '' : '');
  await assert.rejects(applyPlan(git, [{ message: 'a', units: [u[0]] }]), (e) => e.done === 0 && /src\/a\.py/.test(e.message));
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitland-split-'));
  const git = (args, input) => execFileSync('git', args, { cwd: dir, input: input ?? '', encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  git(['config', 'commit.gpgsign', 'false']);
  return { dir, git };
}

test('applyPlan stops when a commit hook changed what the commit holds', async () => {
  const { dir, git } = repo();
  const lines = Array.from({ length: 30 }, (_, i) => `l${i}`);
  fs.writeFileSync(path.join(dir, 'a.txt'), lines.join('\n') + '\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  const ch = [...lines];
  ch[1] = 'top';
  ch[25] = 'bottom';
  fs.writeFileSync(path.join(dir, 'a.txt'), ch.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\ngit add -u\n', { mode: 0o755 });
  const units = unitsFromDiff(git(['diff', 'HEAD', '--no-color']));
  await assert.rejects(
    applyPlan(async (a, i) => git(a, i), [{ message: 'top', units: [units[0]] }, { message: 'bottom', units: [units[1]] }]),
    (e) => e.done === 1 && /hook/i.test(e.message),
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('applyPlan keeps the bytes of non-UTF-8 files when git is read and fed as latin1', async () => {
  const { dir } = repo();
  const raw = (args, input) => execFileSync('git', args, { cwd: dir, input: Buffer.from(input ?? '', 'latin1') }).toString('latin1');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  raw(['add', '.']);
  raw(['commit', '-qm', 'init']);
  fs.writeFileSync(path.join(dir, 'l1.txt'), Buffer.from([0xe9, 0x74, 0xe9, 0x0a]));
  raw(['add', '-N', 'l1.txt']);
  const units = unitsFromDiff(raw(['diff', 'HEAD', '--binary', '--no-color']));
  assert.strictEqual(await applyPlan(raw, [{ message: 'latin1', units }]), 1);
  assert.deepStrictEqual([...execFileSync('git', ['show', 'HEAD:l1.txt'], { cwd: dir })], [0xe9, 0x74, 0xe9, 0x0a]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unitsFromDiff counts "-- comment" and "++x" lines', () => {
  const u = unitsFromDiff('diff --git a/x.sql b/x.sql\n--- a/x.sql\n+++ b/x.sql\n@@ -1,2 +1,2 @@\n--- old comment\n+++x\n');
  assert.deepStrictEqual([u[0].added, u[0].deleted], [1, 1]);
});

test('parseGroups: an answer with no commit line is no plan (not one commit holding everything)', () => {
  assert.deepStrictEqual(parseGroups('Sorry, I cannot help with that.', ['U1', 'U2'], true), []);
});

test('parseGroups: looser forms a model may use', () => {
  const ids = ['U1', 'U2', 'U3', 'U4', 'U5'];
  const text = ['1. U1, U4: feat: add runbook', '- [U2,U3] docs: update CHANGELOG', '**COMMIT** U5 — fix: typo', '- feat(docs): no ids here'].join('\n');
  assert.deepStrictEqual(parseGroups(text, ids, true), [
    { message: 'feat: add runbook', ids: ['U1', 'U4'] },
    { message: 'docs: update CHANGELOG', ids: ['U2', 'U3'] },
    { message: 'fix: typo', ids: ['U5'] },
  ]);
});
