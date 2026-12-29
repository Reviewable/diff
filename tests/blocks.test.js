'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeBaseChanges, decodeBlob, matchRenamedFilesBySha, matchRenamedFilesByContent
} = require('../blocks.js');

test('a clean rebase onto unrelated base changes has base changes only', () => {
  const leftBase = 'one\ntwo\nthree\nfour\n';
  const rightBase = 'zero\none\ntwo\nthree\nfour\n';
  assert.deepEqual(computeBaseChanges({
    leftBase, left: leftBase.replace('three', 'THREE'),
    rightBase, right: rightBase.replace('three', 'THREE')
  }), {baseChangesOnly: true, baseChangesMissing: false});
});

test('an edit made during the rebase is not a base change', () => {
  const leftBase = 'one\ntwo\nthree\nfour\n';
  const rightBase = 'zero\none\ntwo\nthree\nfour\n';
  assert.deepEqual(computeBaseChanges({
    leftBase, left: leftBase.replace('three', 'THREE'),
    rightBase, right: rightBase.replace('three', 'THREE').replace('four', 'FOUR')
  }), {baseChangesOnly: false, baseChangesMissing: false});
});

test('a head that drops a base change is missing base changes', () => {
  const leftBase = 'one\ntwo\nthree\n';
  const rightBase = 'one\nTWO\nthree\n';
  assert.deepEqual(computeBaseChanges({
    leftBase, left: 'one\ntwo\nthree\nfour\n',
    rightBase, right: 'one\ntwo\nthree\nfour\n'
  }), {baseChangesOnly: true, baseChangesMissing: true});
});

test('deleting a line next to its whitespace variant is not a base change', () => {
  // Aligning heads by whitespace-normalized text pairs the surviving line with the deleted one, so
  // the pair comes from different base lines and mustn't count as a base change.
  assert.deepEqual(computeBaseChanges({
    leftBase: 'x\nitem\nitem \n', left: 'x\nitem\nitem \n',
    rightBase: 'y\nitem\nitem \n', right: 'y\nitem \n'
  }), {baseChangesOnly: false, baseChangesMissing: false});
});

test('missing files are treated as empty', () => {
  assert.deepEqual(computeBaseChanges({
    leftBase: null, left: 'one\n', rightBase: 'zero\n', right: 'zero\none\n'
  }), {baseChangesOnly: true, baseChangesMissing: false});
});

test('blobs decode using their declared charset, falling back to lossy decoding', () => {
  assert.deepEqual(
    decodeBlob(new TextEncoder().encode('h\u00e9llo\n'), 'application/vnd.github.raw'),
    {content: 'h\u00e9llo\n', binary: false});
  assert.deepEqual(
    decodeBlob(new Uint8Array([0x68, 0xe9]), 'text/plain; charset=latin1'),
    {content: 'h\u00e9', binary: false});
  assert.deepEqual(
    decodeBlob(new Uint8Array([0x68, 0xff]), undefined), {content: 'h\ufffd', binary: true});
});

test('renamed files match by sha first, then by similar contents', async () => {
  const lines = Array.from({length: 20}, (unused, i) => `line ${i}`);
  const contents = {
    old: lines.join('\n'), new: lines.map(line => line === 'line 3' ? 'LINE 3' : line).join('\n'),
    other: 'something else entirely\n', moved: 'same\n', copy: 'same\n'
  };
  const files = [
    {key: 'old', action: 'removed', sha: 'a', type: 'blob'},
    {key: 'new', action: 'added', sha: 'b', type: 'blob'},
    {key: 'other', action: 'added', sha: 'c', type: 'blob'},
    {key: 'moved', action: 'removed', sha: 'd', type: 'blob'},
    {key: 'copy', action: 'added', sha: 'd', type: 'blob'},
    {key: 'sub', action: 'added', sha: 'e', type: 'commit'}
  ];
  const matching = matchRenamedFilesBySha(files);
  assert.deepEqual(Object.keys(matching.filemap).sort(), ['copy', 'moved']);
  assert.equal(matching.filemap.copy.key, 'moved');
  assert.deepEqual(matching.added.map(file => file.key), ['new', 'other']);
  assert.deepEqual(matching.removed.map(file => file.key), ['old']);
  const filemap = await matchRenamedFilesByContent(matching, file => contents[file.key]);
  assert.equal(filemap.new.key, 'old');
  assert.equal(filemap.old.key, 'new');
  assert.equal(filemap.other, undefined);
});

test('rename matching ignores whitespace and rejects dissimilar files', async () => {
  const files = [
    {key: 'old', action: 'removed', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'}
  ];
  const similar = {old: 'a\nb\nc\n', new: '  a\n  b\n  c\n'};
  const filemap =
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), file => similar[file.key]);
  assert.equal(filemap.new.key, 'old');
  const dissimilar = {old: 'a\nb\nc\n', new: 'x\ny\nz\n'};
  assert.deepEqual(
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), file => dissimilar[file.key]),
    {});
});

test('rename matching compares line order within the diff budget', async () => {
  const files = [
    {key: 'old', action: 'removed', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'}
  ];
  const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const contents = {old: lines.join('\n') + '\n', new: lines.slice().reverse().join('\n') + '\n'};
  const readContents = file => contents[file.key];
  assert.deepEqual(
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), readContents), {});
  // Without a budget for line diffs, only the shared lines count.
  const filemap = await matchRenamedFilesByContent(
    matchRenamedFilesBySha(files), readContents, {diffBudget: 0});
  assert.equal(filemap.new.key, 'old');
});

test('rename matching ranks pairs by shared lines past the diff budget', async () => {
  const common = Array.from({length: 20}, (_, i) => `common ${i}`);
  const files = [], contents = {};
  for (let i = 0; i < 12; i++) {
    files.push({key: `old${i}`, action: 'removed', sha: `a${i}`});
    files.push({key: `new${i}`, action: 'added', sha: `b${i}`});
    contents[`old${i}`] = [...common, `unique ${i}`, `edited ${i}`].join('\n');
    contents[`new${i}`] = [...common, `unique ${i}`, `EDITED ${i}`].join('\n');
  }
  const readContents = file => contents[file.key];
  // 144 pairs share enough lines: past the default budget, but within a raised one.
  for (const [diffBudget, expectedPauses] of [[undefined, 12], [144, 12 + 144]]) {
    let pauses = 0;
    const filemap = await matchRenamedFilesByContent(
      matchRenamedFilesBySha(files), readContents, {diffBudget, pause: () => {pauses++;}});
    for (let i = 0; i < 12; i++) assert.equal(filemap[`new${i}`].key, `old${i}`);
    assert.equal(pauses, expectedPauses);
  }
});

test('rename matching counts lines whose codes form surrogate pairs separately', async () => {
  // Hash enough distinct lines first that later ones get codes in the surrogate ranges.
  const highs = Array.from({length: 50}, (_, i) => `high ${i}`);
  const lows = Array.from({length: 50}, (_, i) => `low ${i}`);
  const filler = [
    ...Array.from({length: 0xD7FF}, (_, i) => `filler ${i}`), ...highs,
    ...Array.from({length: 0xDC00 - 0xD800 - 50}, (_, i) => `padding ${i}`), ...lows
  ].join('\n') + '\n';
  const body = highs.flatMap((line, i) => [line, lows[i]]);
  const contents = {
    filler, new: body.join('\n') + '\n', old: body.map(line => `  ${line}`).join('\n') + '\n'
  };
  const files = [
    {key: 'filler', action: 'added', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'},
    {key: 'old', action: 'removed', sha: 'c'}
  ];
  const filemap =
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), file => contents[file.key]);
  assert.equal(filemap.new.key, 'old');
});
