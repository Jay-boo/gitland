// Pull request tour (src/tour/prTour.pure.ts).
const test = require('node:test');
const assert = require('node:assert');
const { numberedDiff, parseTour, tourMarkdown } = require('../../out/unit/prTour.js');

const diff = [
  'diff --git a/src/model.py b/src/model.py',
  'index 1..2 100644',
  '--- a/src/model.py',
  '+++ b/src/model.py',
  '@@ -10,3 +10,4 @@ class Order:',
  ' a = 1',
  '-b = 2',
  '+b = 3',
  '+c = 4',
  ' d = 5',
  'diff --git a/package-lock.json b/package-lock.json',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1 +1 @@',
  '-x',
  '+y',
  'diff --git a/src/service.py b/src/service.py',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/service.py',
  '@@ -0,0 +1,2 @@',
  '+import model',
  '+run()',
  '',
].join('\n');

test('numberedDiff: new-side line numbers on kept and added lines, generated files left out, budget respected', () => {
  const r = numberedDiff(diff, 100000);
  assert.deepStrictEqual(r.files, ['src/model.py', 'src/service.py']);
  assert.deepStrictEqual(r.skipped, ['package-lock.json']);
  assert.ok(r.text.includes('   10   a = 1'), r.text);
  assert.ok(r.text.includes('      - b = 2'));
  assert.ok(r.text.includes('   11 + b = 3'));
  assert.ok(r.text.includes('   13   d = 5'));
  assert.ok(r.text.includes('    2 + run()'));
  const small = numberedDiff(diff, 120);
  assert.deepStrictEqual(small.files, ['src/model.py', 'src/service.py'], 'every file stays in the tour');
  assert.ok(small.text.length < 400);
  assert.ok(small.text.includes('not shown'));
});

test('parseTour: steps with why and locations; files no step mentions go in "Everything else"', () => {
  const text = [
    'Sure! Here is the tour.',
    'STEP 1. The order model',
    'WHY: Orders get a new field c,',
    'which the service reads.',
    'AT src/model.py:11-12',
    'STEP Then the service',
    'WHY It uses the model.',
    'AT `b/src/service.py:1`, src/nope.py:3',
    'AT src/model.py',
  ].join('\n');
  const files = ['src/model.py', 'src/service.py', 'src/other.py'];
  assert.deepStrictEqual(parseTour(text, files, true), [
    { title: 'The order model', why: 'Orders get a new field c, which the service reads.', at: [{ path: 'src/model.py', start: 11, end: 12 }] },
    { title: 'Then the service', why: 'It uses the model.', at: [{ path: 'src/service.py', start: 1, end: 1 }, { path: 'src/model.py' }] },
    { title: 'Everything else', why: 'Changes the steps above do not cover.', at: [{ path: 'src/other.py' }] },
  ]);
  // Streaming: no "Everything else" yet.
  assert.strictEqual(parseTour(text, files, false).length, 2);
});

test('tourMarkdown: numbered steps with their locations', () => {
  const md = tourMarkdown([{ title: 'Model', why: 'New field.', at: [{ path: 'src/model.py', start: 11, end: 12 }, { path: 'a.py' }] }]);
  assert.strictEqual(md, '## Review tour\n\n1. **Model**: New field.\n   `src/model.py:11-12`, `a.py`\n');
});

test('numberedDiff: old path of renamed files, deleted files', () => {
  const r = numberedDiff('diff --git a/old.py b/new.py\nsimilarity index 90%\nrename from old.py\nrename to new.py\n--- a/old.py\n+++ b/new.py\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/gone.py b/gone.py\ndeleted file mode 100644\n--- a/gone.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n', 1000);
  assert.deepStrictEqual(r.files, ['new.py', 'gone.py']);
  assert.deepStrictEqual(r.renamed, { 'new.py': 'old.py' });
  assert.deepStrictEqual(r.deleted, ['gone.py']);
});
