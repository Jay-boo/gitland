// Folder tree of the Changes view (media/changesTree.js).
const test = require('node:test');
const assert = require('node:assert');
const { buildTree, pathsUnder } = require('../../media/changesTree.js');

const f = (path, extra = {}) => ({ path, ...extra });
/** Compact picture of a tree: dirs as "name/(files)[children]", files by path. */
const shape = (nodes) => nodes.map((n) => (n.kind === 'dir' ? { dir: n.name, path: n.path, files: n.files, children: shape(n.children) } : n.file.path));

const docs = [f('DOCUMENTATION/Runbooks/b.md'), f('DOCUMENTATION/Runbooks/a.md'), f('DOCUMENTATION/README.md'), f('README.md')];

test('buildTree groups by folder, folders first, then files by name', () => {
  assert.deepStrictEqual(shape(buildTree(docs)), [
    {
      dir: 'DOCUMENTATION',
      path: 'DOCUMENTATION',
      files: 3,
      children: [
        { dir: 'Runbooks', path: 'DOCUMENTATION/Runbooks', files: 2, children: ['DOCUMENTATION/Runbooks/a.md', 'DOCUMENTATION/Runbooks/b.md'] },
        'DOCUMENTATION/README.md',
      ],
    },
    'README.md',
  ]);
});

test('buildTree compacts single-folder chains', () => {
  assert.deepStrictEqual(shape(buildTree([f('src/kerwin_direct/config.py'), f('src/kerwin_direct/x/y.py')])), [
    {
      dir: 'src/kerwin_direct',
      path: 'src/kerwin_direct',
      files: 2,
      children: [{ dir: 'x', path: 'src/kerwin_direct/x', files: 1, children: ['src/kerwin_direct/x/y.py'] }, 'src/kerwin_direct/config.py'],
    },
  ]);
});

test('buildTree stops compacting at a folder with files', () => {
  assert.deepStrictEqual(shape(buildTree([f('a/b/x.md'), f('a/b/c/y.md')])), [
    { dir: 'a/b', path: 'a/b', files: 2, children: [{ dir: 'c', path: 'a/b/c', files: 1, children: ['a/b/c/y.md'] }, 'a/b/x.md'] },
  ]);
});

test('buildTree keeps renamed files at their new path', () => {
  const t = buildTree([f('new/f.md', { oldPath: 'old/f.md' })]);
  assert.deepStrictEqual(shape(t), [{ dir: 'new', path: 'new', files: 1, children: ['new/f.md'] }]);
  assert.strictEqual(t[0].children[0].file.oldPath, 'old/f.md');
});

test('pathsUnder lists every file in tree order', () => {
  assert.deepStrictEqual(pathsUnder(buildTree(docs)[0]), ['DOCUMENTATION/Runbooks/a.md', 'DOCUMENTATION/Runbooks/b.md', 'DOCUMENTATION/README.md']);
});

test('buildTree of no files', () => {
  assert.deepStrictEqual(buildTree([]), []);
});

test('outside drops the selected files under a folder of one group', () => {
  const { outside } = require('../../media/changesTree.js');
  const sel = ['unstaged\nDOC/Runbooks/a.md', 'unstaged\nDOC/Runbooks/b.md', 'unstaged\nDOC/README.md', 'unstaged\nDOC/Runbooks-old.md', 'staged\nDOC/Runbooks/a.md'];
  assert.deepStrictEqual(outside(sel, 'unstaged', 'DOC/Runbooks'), ['unstaged\nDOC/README.md', 'unstaged\nDOC/Runbooks-old.md', 'staged\nDOC/Runbooks/a.md']);
});

test('buildTree sums the added / deleted lines of a folder (untracked files count 0)', () => {
  const t = buildTree([f('d/a.md', { added: 6, deleted: 4 }), f('d/e/b.md', { added: 12, deleted: 9 }), f('d/c.md', { status: 'U' })]);
  assert.strictEqual(t[0].added, 18);
  assert.strictEqual(t[0].deleted, 13);
  assert.strictEqual(t[0].children[0].added, 12);
});

test('dirPaths lists every folder of a tree', () => {
  const { dirPaths } = require('../../media/changesTree.js');
  assert.deepStrictEqual(dirPaths(buildTree(docs)), ['DOCUMENTATION', 'DOCUMENTATION/Runbooks']);
  assert.deepStrictEqual(dirPaths(buildTree([f('README.md')])), []);
});
