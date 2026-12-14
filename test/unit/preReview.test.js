// Pre-review of a branch (src/review/preReview.pure.ts).
const test = require('node:test');
const assert = require('node:assert');
const { splitDiff, quickChecks, budgetDiff, acceptanceCriteria, parseReview, commentableLines, reviewComments, foldComments } = require('../../out/unit/preReview.js');

const patch = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -10,3 +10,5 @@ export function run() {',
  '   const a = 1;',
  '+  console.log(a);',
  '-  old();',
  '+  // TODO: handle errors',
  '   return a;',
  'diff --git a/tests/app.test.js b/tests/app.test.js',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/tests/app.test.js',
  '@@ -0,0 +1,2 @@',
  "+it.only('runs', () => {});",
  '+const password = "hunter2";',
  'diff --git a/package-lock.json b/package-lock.json',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1,1 +1,1 @@',
  '-  "version": "1"',
  '+  "version": "2"',
  'diff --git a/old.py b/old.py',
  'deleted file mode 100644',
  '--- a/old.py',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-print("bye")',
].join('\n');

test('splitDiff gives each file its path and text', () => {
  const files = splitDiff(patch);
  assert.deepStrictEqual(files.map((f) => f.path), ['src/app.ts', 'tests/app.test.js', 'package-lock.json', 'old.py']);
  assert.ok(files[0].text.startsWith('diff --git a/src/app.ts'));
  assert.ok(files[0].text.includes('return a;'));
});

test('quickChecks flags added lines only, with new-side line numbers', () => {
  const found = quickChecks(patch).map((f) => `${f.path}:${f.line} ${f.rule}`);
  assert.deepStrictEqual(found, [
    'src/app.ts:11 debug',
    'src/app.ts:12 todo',
    'tests/app.test.js:1 focused-test',
    'tests/app.test.js:2 secret',
  ]);
});

test('quickChecks catches conflict markers and private keys', () => {
  const p = ['diff --git a/a.md b/a.md', '--- a/a.md', '+++ b/a.md', '@@ -0,0 +1,4 @@', '+<<<<<<< HEAD', '+Title', '+=======', '+-----BEGIN RSA PRIVATE KEY-----'].join('\n');
  assert.deepStrictEqual(quickChecks(p).map((f) => `${f.line} ${f.rule}`), ['1 conflict', '3 conflict', '4 secret']);
});

test('budgetDiff leaves out generated files and lists what does not fit', () => {
  const big = { path: 'big.ts', text: 'x'.repeat(500) };
  const out = budgetDiff([{ path: 'a.ts', text: 'aaa' }, { path: 'package-lock.json', text: 'l' }, { path: 'dist/x.js', text: 'd' }, big, { path: 'b.ts', text: 'bbb' }], 100);
  assert.deepStrictEqual(out.included, ['a.ts', 'b.ts']);
  assert.deepStrictEqual(out.skipped, [
    { path: 'package-lock.json', reason: 'generated' },
    { path: 'dist/x.js', reason: 'generated' },
    { path: 'big.ts', reason: 'too large' },
  ]);
  assert.strictEqual(out.diff, 'aaa\nbbb');
});

test('acceptanceCriteria from an Azure DevOps section (HTML)', () => {
  const d = { format: 'html', sections: [{ title: 'Acceptance Criteria', body: '<ul><li>Shows the <b>date</b></li><li>Works offline&nbsp;too</li></ul>' }], description: '' };
  assert.deepStrictEqual(acceptanceCriteria(d), ['Shows the date', 'Works offline too']);
});

test('acceptanceCriteria from a markdown checklist or an "Acceptance criteria" heading', () => {
  assert.deepStrictEqual(acceptanceCriteria({ format: 'markdown', sections: [], description: 'Intro\n\n- [ ] Export CSV\n- [x] Keep filters\n' }), ['Export CSV', 'Keep filters']);
  assert.deepStrictEqual(
    acceptanceCriteria({ format: 'markdown', sections: [], description: '## Context\nblah\n## Acceptance criteria\n- Login works\n* Logout works\n## Notes\n- not this' }),
    ['Login works', 'Logout works'],
  );
  assert.deepStrictEqual(acceptanceCriteria({ format: 'markdown', sections: [], description: 'Nothing here' }), []);
});

test('parseReview reads findings and criteria, ignores the rest', () => {
  const text = [
    'Here is my review:',
    'ISSUE src/app.ts:42 — Division by zero when the list is empty',
    '- WARN `src/db.py:7` - Connection never closed',
    'NOTE README.md — Mention the new setting',
    'CRITERION covered — Shows the date — formatDate() in src/app.ts',
    'CRITERION missing — Works offline too — no cache code in the diff',
    'CRITERION banana — x — y',
  ].join('\n');
  assert.deepStrictEqual(parseReview(text), {
    findings: [
      { severity: 'issue', path: 'src/app.ts', line: 42, message: 'Division by zero when the list is empty', inDiff: true },
      { severity: 'warn', path: 'src/db.py', line: 7, message: 'Connection never closed', inDiff: true },
      { severity: 'note', path: 'README.md', line: undefined, message: 'Mention the new setting', inDiff: true },
    ],
    criteria: [
      { status: 'covered', text: 'Shows the date', reason: 'formatDate() in src/app.ts' },
      { status: 'missing', text: 'Works offline too', reason: 'no cache code in the diff' },
    ],
  });
});

test('parseReview of a half-streamed answer keeps complete lines only', () => {
  assert.deepStrictEqual(parseReview('ISSUE a.ts:1 — First\nISSUE b.ts:2 — Sec').findings.map((f) => f.path), ['a.ts']);
});

// ---- review fixes ----
const { matchCriteria } = require('../../out/unit/preReview.js');
const diffOf = (path, added, start = 1) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -0,0 +${start},${added.length} @@`, ...added.map((l) => `+${l}`)].join('\n');

test('quickChecks: fewer false positives', () => {
  const rules = (path, lines) => quickChecks(diffOf(path, lines)).map((f) => `${f.line} ${f.rule}`);
  assert.deepStrictEqual(rules('ml/train.py', ['model.fit(X, y)', 'clf.fit(X)']), [], 'fit() of a model is not a focused test');
  assert.deepStrictEqual(rules('t/a.spec.js', ["fit('x', () => {})"]), ['1 focused-test']);
  assert.deepStrictEqual(rules('README.md', ['Title', '=======', 'console.log(x)', 'TODO later']), [], 'docs: no conflict, debug or todo');
  assert.deepStrictEqual(rules('notebooks/load.py', ['print("rows", n)']), [], 'notebooks print on purpose');
  assert.deepStrictEqual(rules('src/a.ts', ['// attach the debugger here', 'debugger;']), ['2 debug']);
  assert.deepStrictEqual(rules('src/i18n.ts', ['password: "Password",', 'api_key = "YOUR_API_KEY"', 'token: "${env.TOKEN}"', 'secret = "<secret>"', 'password = "s3cr3t-Pw"']), ['5 secret']);
  assert.deepStrictEqual(rules('a.txt', ['<<<<<<< HEAD\r', 'x\r', '=======\r', '>>>>>>> b\r']), ['1 conflict', '3 conflict', '4 conflict'], 'CRLF conflict markers');
});

test('splitDiff: rename without content change, paths with spaces', () => {
  const p = ['diff --git a/old.ts b/new.ts', 'similarity index 100%', 'rename from old.ts', 'rename to new.ts', 'diff --git a/my file.ts b/my file.ts', '--- a/my file.ts\t', '+++ b/my file.ts\t', '@@ -0,0 +1 @@', '+x'].join('\n');
  assert.deepStrictEqual(splitDiff(p).map((f) => f.path), ['new.ts', 'my file.ts']);
});

test('budgetDiff reads the start of a big file instead of skipping it', () => {
  const out = budgetDiff([{ path: 'a.ts', text: 'a'.repeat(1000) }, { path: 'big.ts', text: 'b'.repeat(9000) }], 5000);
  assert.deepStrictEqual(out.included, ['a.ts', 'big.ts']);
  assert.deepStrictEqual(out.skipped, [{ path: 'big.ts', reason: 'partly read' }]);
  assert.ok(out.diff.length <= 5100);
});

test('acceptanceCriteria: HTML blocks, Given/When/Then, bold headings, numeric entities', () => {
  const blocks = { format: 'html', sections: [{ title: 'Acceptance Criteria', body: '<div><b>Scenario 1</b></div><div>Given a cart</div><div>When I pay</div><div>Then I see the date</div><div>Works offline&#160;too &#8217;ok&#8217;</div>' }] };
  assert.deepStrictEqual(acceptanceCriteria(blocks), ['Given a cart When I pay Then I see the date', 'Works offline too ’ok’']);
  const listOnly = { format: 'html', sections: [{ title: 'Acceptance Criteria', body: '<div>Intro text</div><ul><li>A</li><li>B</li></ul>' }] };
  assert.deepStrictEqual(acceptanceCriteria(listOnly), ['A', 'B']);
  const jira = { format: 'html', sections: [], description: '<p>Context</p><p><strong>Acceptance Criteria</strong></p><ul><li>Login works</li></ul><p><strong>Notes</strong></p><ul><li>no</li></ul>' };
  assert.deepStrictEqual(acceptanceCriteria(jira), ['Login works']);
  assert.deepStrictEqual(acceptanceCriteria({ format: 'markdown', sections: [], description: 'Acceptance criteria:\n- One\n- Two\n\nOther:\n- x' }), ['One', 'Two']);
});

test('parseReview: usual model formats, a/ b/ prefixes, unknown paths', () => {
  const known = ['src/a.ts', 'src/my file.ts'];
  const r = parseReview(
    [
      '[ISSUE] `src/a.ts`:42 — first',
      '+ WARN b/src/a.ts:42:7 - second',
      'NOTE (src/a.ts:9) — third',
      'ISSUE src/a.ts line 12 — fourth - with a dash',
      'WARN src/my file.ts:3 — fifth',
      'ISSUE src\\a.ts:5 — sixth',
      'NOTE ghost.ts:1 — seventh',
    ].join('\n'),
    true,
    known,
  );
  assert.deepStrictEqual(
    r.findings.map((f) => [f.path, f.line, f.message, f.inDiff]),
    [
      ['src/a.ts', 42, 'first', true],
      ['src/a.ts', 42, 'second', true],
      ['src/a.ts', 9, 'third', true],
      ['src/a.ts', 12, 'fourth - with a dash', true],
      ['src/my file.ts', 3, 'fifth', true],
      ['src/a.ts', 5, 'sixth', true],
      ['ghost.ts', 1, 'seventh', false],
    ],
  );
});

test('parseReview: criteria split on the long dash first', () => {
  const r = parseReview('CRITERION covered — Export CSV - with headers — done in x.ts', true);
  assert.deepStrictEqual(r.criteria, [{ status: 'covered', text: 'Export CSV - with headers', reason: 'done in x.ts' }]);
});

test('matchCriteria keeps the ticket order and shows the ones without a verdict', () => {
  const verdicts = [
    { status: 'missing', text: 'works offline too', reason: 'no cache' },
    { status: 'covered', text: 'Shows the date on the checkout', reason: 'Summary.tsx' },
    { status: 'covered', text: 'Shows the date on the checkout', reason: 'duplicate' },
  ];
  assert.deepStrictEqual(matchCriteria(['Shows the date', 'Works offline too', 'Sends an email'], verdicts), [
    { status: 'covered', text: 'Shows the date', reason: 'Summary.tsx' },
    { status: 'missing', text: 'Works offline too', reason: 'no cache' },
    { status: 'unclear', text: 'Sends an email', reason: 'No verdict from the AI.' },
  ]);
});

test('commentableLines: the new file lines inside the hunks (added and context)', () => {
  const lines = commentableLines(patch);
  assert.deepStrictEqual([...lines.get('src/app.ts')], [10, 11, 12, 13]);
  assert.deepStrictEqual([...lines.get('tests/app.test.js')], [1, 2]);
});

test('reviewComments: on the line when it is in the diff, else in the summary with the criteria', () => {
  const commentable = commentableLines(patch);
  const r = reviewComments(
    {
      findings: [
        { severity: 'issue', path: 'src/app.ts', line: 11, message: 'Logs the secret.', inDiff: true },
        { severity: 'warn', path: 'src/app.ts', line: 80, message: 'Not in the diff.', inDiff: true },
        { severity: 'note', path: 'src/app.ts', line: undefined, message: 'No line.', inDiff: true },
      ],
      quick: [{ path: 'tests/app.test.js', line: 1, rule: 'focused-test', text: "it.only('runs', () => {});" }],
      criteria: [{ status: 'missing', text: 'Sends an email', reason: 'no mailer' }],
      ticket: { label: '#12' },
    },
    commentable,
  );
  assert.deepStrictEqual(
    r.comments.map((c) => [c.path, c.line]),
    [['src/app.ts', 11], ['tests/app.test.js', 1]],
  );
  assert.match(r.comments[0].body, /Issue\*\*: Logs the secret\./);
  assert.match(r.summary, /4 findings \(1 issue\), 2 on the lines\./);
  assert.match(r.summary, /Not in the diff\. — `src\/app\.ts:80`/);
  assert.match(r.summary, /No line\. — `src\/app\.ts`/);
  assert.match(r.summary, /\*\*Ticket #12\*\*: 0\/1 acceptance criteria covered\n- ❌ Sends an email — no mailer/);
});

test('foldComments: refused inline comments join the summary', () => {
  const refused = [{ path: 'a.ts', line: 3, body: 'Bad.' }];
  const empty = reviewComments({ findings: [], quick: [], criteria: [] }, new Map()).summary;
  assert.match(foldComments(empty, refused), /\*\*Findings\*\*\n- Bad\. — `a\.ts:3`\n\n<sub>/);
  const withList = '### X\n\n**Findings**\n- Old\n\n<sub>s</sub>';
  assert.strictEqual(foldComments(withList, refused), '### X\n\n**Findings**\n- Bad. — `a.ts:3`\n- Old\n\n<sub>s</sub>');
  assert.strictEqual(foldComments(withList, []), withList);
});
