// Tidy up with AI, interactive rebase (src/rebase/tidyRebase.pure.ts).
const test = require('node:test');
const assert = require('node:assert');
const { parseTidy } = require('../../out/unit/tidyRebase.js');

const commits = [
  { sha: 'aaaaaaa1111', short: 'aaaaaaa' },
  { sha: 'bbbbbbb2222', short: 'bbbbbbb' },
  { sha: 'ccccccc3333', short: 'ccccccc' },
  { sha: 'ddddddd4444', short: 'ddddddd' },
];

test('parseTidy: new order, actions, messages and reasons', () => {
  const text = [
    'Here is the plan:',
    'reword aaaaaaa | feat: add the export job | "wip" says nothing',
    'fixup ccccccc | | typo fix of the export job',
    'pick bbbbbbb | |',
    '- `pick ddddddd`',
  ].join('\n');
  assert.deepStrictEqual(parseTidy(text, commits), [
    { sha: 'aaaaaaa1111', action: 'reword', message: 'feat: add the export job', why: '"wip" says nothing' },
    { sha: 'ccccccc3333', action: 'fixup', why: 'typo fix of the export job' },
    { sha: 'bbbbbbb2222', action: 'pick' },
    { sha: 'ddddddd4444', action: 'pick' },
  ]);
});

test('parseTidy: never drops nor edits; forgotten commits kept in place; unknown and repeated ignored; first not melded', () => {
  const text = ['squash bbbbbbb | | first line cannot meld', 'drop ccccccc | | not needed', 'edit aaaaaaa', 'pick 9999999', 'pick ccccccc'].join('\n');
  assert.deepStrictEqual(parseTidy(text, commits), [
    { sha: 'bbbbbbb2222', action: 'pick', why: 'first line cannot meld' },
    { sha: 'ccccccc3333', action: 'pick', why: 'not needed' },
    { sha: 'aaaaaaa1111', action: 'pick' },
    { sha: 'ddddddd4444', action: 'pick' },
  ]);
});

test('parseTidy: a pick with a new message is a reword; an answer with no line is no plan', () => {
  assert.deepStrictEqual(parseTidy('pick aaaaaaa | fix: better', commits.slice(0, 1)), [{ sha: 'aaaaaaa1111', action: 'reword', message: 'fix: better' }]);
  assert.strictEqual(parseTidy('Looks good to me!', commits), undefined);
});
