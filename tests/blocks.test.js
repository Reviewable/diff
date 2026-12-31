'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeBaseChanges, decodeBlob, matchRenamedFilesBySha, matchRenamedFilesByContent
} = require('../blocks.js');

test('a clean rebase onto unrelated base changes has base changes only', async () => {
  const leftBase = 'one\ntwo\nthree\nfour\n';
  const rightBase = 'zero\none\ntwo\nthree\nfour\n';
  assert.deepEqual(await computeBaseChanges({
    leftBase, left: leftBase.replace('three', 'THREE'),
    rightBase, right: rightBase.replace('three', 'THREE')
  }), {baseChangesOnly: true, baseChangesMissing: false});
});

test('an edit made during the rebase is not a base change', async () => {
  const leftBase = 'one\ntwo\nthree\nfour\n';
  const rightBase = 'zero\none\ntwo\nthree\nfour\n';
  assert.deepEqual(await computeBaseChanges({
    leftBase, left: leftBase.replace('three', 'THREE'),
    rightBase, right: rightBase.replace('three', 'THREE').replace('four', 'FOUR')
  }), {baseChangesOnly: false, baseChangesMissing: false});
});

test('a head that drops a base change is missing base changes', async () => {
  const leftBase = 'one\ntwo\nthree\n';
  const rightBase = 'one\nTWO\nthree\n';
  assert.deepEqual(await computeBaseChanges({
    leftBase, left: 'one\ntwo\nthree\nfour\n',
    rightBase, right: 'one\ntwo\nthree\nfour\n'
  }), {baseChangesOnly: true, baseChangesMissing: true});
});

test('deleting a line next to its whitespace variant is not a base change', async () => {
  // Aligning heads by whitespace-normalized text pairs the surviving line with the deleted one, so
  // the pair comes from different base lines and mustn't count as a base change.
  assert.deepEqual(await computeBaseChanges({
    leftBase: 'x\nitem\nitem \n', left: 'x\nitem\nitem \n',
    rightBase: 'y\nitem\nitem \n', right: 'y\nitem \n'
  }), {baseChangesOnly: false, baseChangesMissing: false});
});

test('missing files are treated as empty', async () => {
  assert.deepEqual(await computeBaseChanges({
    leftBase: null, left: 'one\n', rightBase: 'zero\n', right: 'zero\none\n'
  }), {baseChangesOnly: true, baseChangesMissing: false});
});

test('base changes pause before each line diff', async () => {
  let pauses = 0;
  await computeBaseChanges(
    {leftBase: 'a\n', left: 'b\n', rightBase: 'c\n', right: 'd\n'}, {pause: () => {pauses++;}});
  assert.equal(pauses, 4);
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

test('rename matching compares line order, and needs a line diff to match', async () => {
  const files = [
    {key: 'old', action: 'removed', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'}
  ];
  const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const contents = {old: lines.join('\n') + '\n', new: lines.slice().reverse().join('\n') + '\n'};
  const readContents = file => contents[file.key];
  assert.deepEqual(
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), readContents), {});
  // Matching by shared lines alone would pair these up, so without a budget they stay unmatched.
  assert.deepEqual(await matchRenamedFilesByContent(
    matchRenamedFilesBySha(files), readContents, {diffBudget: 0}), {});
});

test('rename matching diffs only the pairs sharing the most lines past the budget', async () => {
  const common = Array.from({length: 20}, (_, i) => `common ${i}`);
  const files = [], contents = {};
  for (let i = 0; i < 12; i++) {
    files.push({key: `old${i}`, action: 'removed', sha: `a${i}`});
    files.push({key: `new${i}`, action: 'added', sha: `b${i}`});
    contents[`old${i}`] = [...common, `unique ${i}`, `edited ${i}`].join('\n');
    contents[`new${i}`] = [...common, `unique ${i}`, `EDITED ${i}`].join('\n');
  }
  // 144 pairs share enough lines, but the 12 renames share the most, so they're among the 100 that
  // get a line diff.
  let pauses = 0;
  const filemap = await matchRenamedFilesByContent(
    matchRenamedFilesBySha(files), file => contents[file.key], {pause: () => {pauses++;}});
  for (let i = 0; i < 12; i++) assert.equal(filemap[`new${i}`].key, `old${i}`);
  // One pause per file read, per added file sized up and compared, and per line diff.
  assert.equal(pauses, 24 + 12 + 12 + 100);
});

test('rename matching ignores empty files, which only match by sha', async () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const files = [
    {key: 'old', action: 'removed', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'}
  ];
  const contents = {old: lines.join('\n') + '\n', new: lines.slice().reverse().join('\n') + '\n'};
  for (let i = 0; i < 11; i++) {
    files.push({key: `removed${i}`, action: 'removed', sha: 'empty'});
    files.push({key: `added${i}`, action: 'added', sha: 'empty'});
  }
  const matching = matchRenamedFilesBySha(files);
  // The sha pass pairs up only one empty file, and the 100 empty pairs left mustn't use up the
  // budget, or the reordered files would be matched without a line diff.
  assert.equal(matching.added.length, 11);
  const filemap = await matchRenamedFilesByContent(matching, file => contents[file.key] ?? '');
  assert.equal(filemap.new, undefined);
});

test('rename matching reads files one at a time, leaving out ones without contents', async () => {
  const files = [
    {key: 'old', action: 'removed', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'},
    {key: 'big', action: 'added', sha: 'c'}
  ];
  const contents = {old: 'a\nb\nc\n', new: 'a\nb\nC\n', big: null};
  let reading = 0, maxReading = 0;
  const filemap = await matchRenamedFilesByContent(matchRenamedFilesBySha(files), async file => {
    maxReading = Math.max(maxReading, ++reading);
    await new Promise(resolve => {setImmediate(resolve);});
    reading--;
    return contents[file.key];
  });
  assert.equal(maxReading, 1);
  assert.equal(filemap.new.key, 'old');
  assert.equal(filemap.big, undefined);
});

test('rename matching leaves out files once there are too many distinct lines', async () => {
  const files = [
    {key: 'renamed', action: 'added', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'},
    {key: 'old', action: 'removed', sha: 'c'}, {key: 'original', action: 'removed', sha: 'd'}
  ];
  const lines = Array.from({length: 0x8000}, (_, i) => `line ${i}`);
  const contents = {
    renamed: 'a\nb\nc\nd\ne\n', new: lines.map(line => `${line} edited`).join('\n'),
    old: lines.join('\n'), original: 'a\nb\nc\nd\n'
  };
  // Encoding lines past the 65,535th would make different lines look the same, so the file that
  // gets there is left out, but files whose lines all came up before still match.
  const filemap =
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), file => contents[file.key]);
  assert.deepEqual(Object.keys(filemap).sort(), ['original', 'renamed']);
  assert.equal(filemap.renamed.key, 'original');
});

test('files with too many distinct lines leave line codes for the files after them', async () => {
  const files = [
    {key: 'huge', action: 'added', sha: 'a'}, {key: 'new', action: 'added', sha: 'b'},
    {key: 'old', action: 'removed', sha: 'c'}
  ];
  const contents = {
    huge: Array.from({length: 0x10000}, (_, i) => `line ${i}`).join('\n'),
    new: 'a\nb\nc\nd\ne\n', old: 'a\nb\nc\nd\n'
  };
  const filemap =
    await matchRenamedFilesByContent(matchRenamedFilesBySha(files), file => contents[file.key]);
  assert.deepEqual(Object.keys(filemap).sort(), ['new', 'old']);
});

test('rename matching leaves files unmatched if counting shared lines takes too long', async () => {
  const common = Array.from({length: 1000}, (_, i) => `common ${i}`);
  const files = [], contents = {};
  for (let i = 0; i < 320; i++) {
    files.push({key: `old${i}`, action: 'removed', sha: `a${i}`});
    files.push({key: `new${i}`, action: 'added', sha: `b${i}`});
    contents[`old${i}`] = [...common, `old ${i}`].join('\n');
    contents[`new${i}`] = [...common, `new ${i}`].join('\n');
  }
  // 320 by 320 files of about 1,000 distinct lines take over 100 million lookups.
  assert.deepEqual(await matchRenamedFilesByContent(
    matchRenamedFilesBySha(files), file => contents[file.key], {diffBudget: Infinity}), {});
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
