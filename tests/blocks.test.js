'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {computeBaseChanges, decodeBlob} = require('../blocks.js');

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
