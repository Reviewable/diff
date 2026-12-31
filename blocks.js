/**
 * Line-level diffing, base change analysis and renamed file matching, shared by Reviewable's diff
 * worker in the browser and its server.  Loads as a CommonJS module in Node, or with importScripts
 * in a worker, where it expects diff.js to have been loaded first and exposes its API as the
 * `diffBlocks` global.
 */

(function(root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./diff.js').diff);
  } else {
    root.diffBlocks = factory(root.diff);
  }
})(typeof self === 'undefined' ? this : self, function(Diff) {
  'use strict';

  const dmp = new Diff();

  /* eslint-disable no-irregular-whitespace */
  // A regex equivalent to \s but without the \n.
  const WHITESPACE_REGEX = /[ \f\r\t\v​\u00a0\u1680​\u180e\u2000​\u2001\u2002​\u2003\u2004​\u2005\u2006​\u2007\u2008​\u2009\u200a​\u2028\u2029​​\u202f\u205f​\u3000]/g;
  const EOF_WHITESPACE_REGEX = /\n[ \f\r\t\v​\u00a0\u1680​\u180e\u2000​\u2001\u2002​\u2003\u2004​\u2005\u2006​\u2007\u2008​\u2009\u200a​\u2028\u2029​​\u202f\u205f​\u3000]+$/;
  /* eslint-enable no-irregular-whitespace */

  function diffLines(left, right, {normalizeWhitespace, deriveUnchangedRanges}) {
    left = left || '';
    right = right || '';
    if (normalizeWhitespace) {
      left = left.replace(EOF_WHITESPACE_REGEX, '\n\x00').replace(WHITESPACE_REGEX, '');
      right = right.replace(EOF_WHITESPACE_REGEX, '\n\x00').replace(WHITESPACE_REGEX, '');
    }
    const a = dmp.diff_linesToChars_(left, right);
    const diffs = dmp.diff_main(a.chars1, a.chars2, false);
    // Don't do semantic cleanup, it makes things worse.
    // dmp.diff_cleanupSemantic(diffs);
    const result = {diffs, leftLength: a.chars1.length, rightLength: a.chars2.length};
    if (deriveUnchangedRanges) {
      [result.forwardUnchangedRanges, result.reverseUnchangedRanges] =
        left && right ? diffsToUnchangedLineRanges(diffs) : [[], []];
    }
    return result;
  }

  function diffsToUnchangedLineRanges(diffs) {
    const leftLineRanges = [], rightLineRanges = [];
    // Line numbers off by one on purpose, so if you use sortedIndex with a (normal, 1-based) line
    // number the index will be even if that line was changed and odd if it was unchanged.
    let leftLineNumber = 0, rightLineNumber = 0;
    diffs.forEach(diff => {
      if (diff[0] === 0) {
        // Be careful not to merge adjacent ranges here, as areBaseChangesMissing relies on them
        // being split to determine whether there's a delete-change in between.
        rightLineRanges.push(rightLineNumber, rightLineNumber + diff[1].length);
        leftLineRanges.push(leftLineNumber, leftLineNumber + diff[1].length);
      }
      if (diff[0] >= 0) rightLineNumber += diff[1].length;
      if (diff[0] <= 0) leftLineNumber += diff[1].length;
    });
    return [leftLineRanges, rightLineRanges];
  }

  function areBaseChangesMissing(lineDiffs) {
    // We want to detect any changed areas in the right base that don't match up precisely with the
    // right head.
    const {diffs} = lineDiffs.leftBaseToRightBase;
    const lineCounts = diffs.map(diff => diff[1].length);
    let rightLineNumber = 1;
    let badDeletePending = false;
    for (let i = 0; i < diffs.length; i++) {
      const delta = diffs[i][0];
      switch (delta) {
        case 0:
          if (badDeletePending) return true;
          break;
        case -1: {
          // We don't really care about base deletes per se, but need to make sure that either it's
          // an edit (see case 1 below) or that the delete brings the base into sync with head.  To
          // check the latter we ensure that the right line just before the delete and the one just
          // after it both fall into the same unchanged range.  (If the right line is the first/last
          // then we check whether there are any changes before/after the first/last unchanged range
          // in the right-base-to-head diff.  This basically pretends that there's a virtual
          // "unchanged" range at the beginning/end of every diff.)
          if (rightLineNumber === 1) {
            badDeletePending = lineDiffs.rightBaseToRightHead.reverseUnchangedRanges[0] !== 0;
          } else if (rightLineNumber > lineDiffs.leftBaseToRightBase.rightLength) {
            badDeletePending =
              last(lineDiffs.rightBaseToRightHead.reverseUnchangedRanges) !==
              lineDiffs.rightBaseToRightHead.rightLength;
          } else {
            const beforeIndex = sortedIndex(
              lineDiffs.rightBaseToRightHead.forwardUnchangedRanges, rightLineNumber - 1);
            const afterIndex = sortedIndex(
              lineDiffs.rightBaseToRightHead.forwardUnchangedRanges, rightLineNumber);
            badDeletePending = beforeIndex !== afterIndex;
          }
          break;
        }
        case 1:
          badDeletePending = false;  // Either a pure add or an edit, either way disregard delete.
          // Adds and edits just need to check whether the new lines fall into an unchanged
          // range in the right-base-to-head diff.
          for (let j = 0; j < lineCounts[i]; j++) {
            const headUnchangedIndex = sortedIndex(
              lineDiffs.rightBaseToRightHead.forwardUnchangedRanges, rightLineNumber + j);
            if (headUnchangedIndex % 2 === 0) return true;
          }
          break;
      }
      if (delta >= 0) rightLineNumber += lineCounts[i];
    }
    return badDeletePending;
  }

  function composeBlocks(lineDiffs, leftLines, rightLines, significantWhitespace) {
    let leftLineNumber = 1, rightLineNumber = 1;
    const blocks = [];

    function mergeSide(side, lastSide) {
      if (side.range) {
        if (lastSide.range) {
          if (side.range[0] !== lastSide.range[1] + 1) {
            throw new Error(
              'Internal error: mergeable block range mismatch, last=' + lastSide.range +
              ', next=' + side.range);
          }
          side.range[0] = lastSide.range[0];
        }
        lastSide.range = side.range;
      }
      if (side.diffs) {
        lastSide.diffs = lastSide.diffs || [];
        lastSide.diffs.push(...side.diffs);
      }
    }

    function unmergeSide(block, side, numLines) {
      if (block.op !== 'change' || block.left.diffs || block.right.diffs) {
        throw new Error(`Internal error: too late to unmerge block (${block.op})`);
      }
      const otherSide = side === 'left' ? 'right' : 'left';
      const sideLines = block[side].range[1] - block[side].range[0] + 1;
      const excessLines = Math.max(
        0, sideLines - (block[otherSide].range[1] - block[otherSide].range[0] + 1));
      numLines = Math.min(Math.max(numLines, excessLines), sideLines);
      const unmergedBlock = {
        op: 'change', quals: {...block.quals}, [otherSide]: {},
        [side]: {range: [block[side].range[1] - numLines + 1, block[side].range[1]]}
      };
      block[side].range[1] = block[side].range[1] - numLines;
      if (block[side].range[0] > block[side].range[1]) delete block[side].range;
      explodeLastBlock();
      blocks.push(unmergedBlock);
    }

    function isBaseChange(block) {  // this will always be a degenerate, single line block
      const leftRange = block.left.range, rightRange = block.right.range;
      if (!(leftRange || rightRange)) return false;
      const leftBaseLine = leftRange ?
        mapToBaseLine(lineDiffs.leftBaseToLeftHead, leftRange[0]) : null;
      const rightBaseLine = rightRange ?
        mapToBaseLine(lineDiffs.rightBaseToRightHead, rightRange[0]) : null;
      if (leftBaseLine === undefined || rightBaseLine === undefined) return false;
      const {forwardUnchangedRanges, reverseUnchangedRanges} = lineDiffs.leftBaseToRightBase;
      const leftBaseIndex = leftRange ? sortedIndex(forwardUnchangedRanges, leftBaseLine) : -1;
      const rightBaseIndex = rightRange ? sortedIndex(reverseUnchangedRanges, rightBaseLine) : -1;
      if (!(leftRange && rightRange)) {
        // A line on one side only must have been added or removed between the bases.
        return (leftRange ? leftBaseIndex : rightBaseIndex) % 2 === 0;
      }
      // Aligning heads by whitespace-normalized text can pair lines carried over from unrelated
      // base lines, so the two base lines must either be the same line or come from the same hunk
      // of changes between the bases.
      if (leftBaseIndex !== rightBaseIndex) return false;
      if (leftBaseIndex % 2 === 0) return true;
      return leftBaseLine - forwardUnchangedRanges[leftBaseIndex - 1] ===
        rightBaseLine - reverseUnchangedRanges[rightBaseIndex - 1];
    }

    // Maps a head line number to the base line it was carried over from, or returns undefined if the
    // head changed the line.
    function mapToBaseLine(baseToHead, headLine) {
      const index = sortedIndex(baseToHead.reverseUnchangedRanges, headLine);
      if (index % 2 === 0) return;
      return baseToHead.forwardUnchangedRanges[index - 1] + headLine -
        baseToHead.reverseUnchangedRanges[index - 1];
    }

    function addBlock(block) {
      block.left = block.left || {};
      block.right = block.right || {};
      block.quals = block.quals || {};
      if (block.op !== 'keep' && !block.quals.base && isBaseChange(block)) block.quals.base = true;
      let lastBlock = last(blocks);
      let mergeable = false;
      if (lastBlock && block.op === lastBlock.op) {
        if (haveEqualQuals(block.quals, lastBlock.quals)) {
          mergeable = true;
        } else if (
          block.op === 'change' &&
          haveEqualQuals(block.quals, lastBlock.quals, 'base')
        ) {
          // Allow only one side to be a base diff, and if so merge and drop the base qual.
          if (block.left.range && !lastBlock.left.range ||
              block.right.range && !lastBlock.right.range) {
            mergeable = true;
          } else if (
            lastBlock.left.range && lastBlock.right.range &&
            !(block.left.range && block.right.range)
          ) {
            const addedRange = block.left.range || block.right.range;
            const numLines = addedRange[1] - addedRange[0] + 1;
            unmergeSide(lastBlock, block.left.range ? 'right' : 'left', numLines);
            mergeable = true;
          }
        }
      }
      lastBlock = last(blocks);  // in case we cleaved above
      if (mergeable) {
        if (lastBlock.quals.base && !block.quals.base) delete lastBlock.quals.base;
        mergeSide(block.left, lastBlock.left);
        mergeSide(block.right, lastBlock.right);
      } else {
        explodeLastBlock();
        blocks.push(block);
      }
    }

    function explodeLastBlock() {
      const lastBlock = last(blocks);
      if (lastBlock && lastBlock.op === 'change') {
        if (lastBlock.left.range && lastBlock.right.range) {
          blocks.pop();
          explodeDiffs(lastBlock, analyzeChangeBlock(lastBlock, leftLines, rightLines));
        } else {
          lastBlock.op = 'replace';
        }
      }
    }

    function explodeDiffs(lastBlock, intraDiffs) {
      let leftNum = lastBlock.left.range[0], rightNum = lastBlock.right.range[0];
      const numDiffLines = intraDiffs[0].length;
      for (let i = 0; i < numDiffLines; i++) {
        const block = {left: {}, right: {}};
        const pair = [intraDiffs[0][i], intraDiffs[1][i]];
        block.op = pair.every(diffList => diffList.every(diff => diff[0])) ? 'replace' : 'edit';
        block.quals = {...lastBlock.quals};
        if (pair[0].length || lastBlock.left.range[1] - leftNum + 1 === numDiffLines - i) {
          block.left = {range: [leftNum, leftNum]};
          leftNum++;
        }
        if (pair[1].length || lastBlock.right.range[1] - rightNum + 1 === numDiffLines - i) {
          block.right = {range: [rightNum, rightNum]};
          rightNum++;
        }
        if (block.op !== 'replace') {
          block.left.diffs = [pair[0]];
          block.right.diffs = [pair[1]];
        }
        addBlock(block);
      }
    }

    const {diffs} = lineDiffs.leftHeadToRightHead;
    const lineCounts = diffs.map(diff => diff[1].length);
    for (let i = 0; i < diffs.length; i++) {
      const diff = diffs[i];
      for (let j = 0; j < lineCounts[i]; j++) {
        switch (diff[0]) {
          case -1:
            addBlock({
              op: 'change', left: {range: [leftLineNumber + j, leftLineNumber + j]}});
            break;
          case 1:
            addBlock({
              op: 'change', right: {range: [rightLineNumber + j, rightLineNumber + j]}});
            break;
          case 0: {
            const same = leftLines[leftLineNumber + j - 1] === rightLines[rightLineNumber + j - 1];
            let whitespace = significantWhitespace !== 'all' && !same;
            if (whitespace && significantWhitespace === 'leading') {
              const leftMatch = leftLines[leftLineNumber + j - 1].match(/^\s*/)[0];
              const rightMatch = rightLines[rightLineNumber + j - 1].match(/^\s*/)[0];
              whitespace = leftMatch === rightMatch;
            }
            addBlock({
              op: same ? 'keep' : 'change',
              quals: whitespace ? {whitespace: true} : {},
              left: {range: [leftLineNumber + j, leftLineNumber + j]},
              right: {range: [rightLineNumber + j, rightLineNumber + j]}});
            break;
          }
        }
      }
      if (diff[0] <= 0) leftLineNumber += lineCounts[i];
      if (diff[0] >= 0) rightLineNumber += lineCounts[i];
    }
    explodeLastBlock();

    if (blocks.length) {
      if (last(leftLines) !== '') last(blocks).left.missingNewline = true;
      if (last(rightLines) !== '') last(blocks).right.missingNewline = true;
    }

    return blocks;
  }

  function analyzeChangeBlock(block, leftLines, rightLines) {
    const left = leftLines.slice(block.left.range[0] - 1, block.left.range[1]).join('\n');
    const right = rightLines.slice(block.right.range[0] - 1, block.right.range[1]).join('\n');
    const diffs = dmp.diff_main(left, right, false);
    dmp.diff_cleanupSemantic(diffs);
    const leftDiffs = [[]], rightDiffs = [[]];

    function balanceDiffs(offset) {
      const numLinesMissing = Math.abs(leftDiffs.length - rightDiffs.length);
      if (numLinesMissing) {
        const shorterDiffs = leftDiffs.length < rightDiffs.length ? leftDiffs : rightDiffs;
        if (offset === -1 && last(shorterDiffs).some(diff => diff && !diff[0])) return;
        for (let i = 0; i < numLinesMissing; i++) shorterDiffs.splice(offset, 0, []);
      }
    }

    function pushDiff(list, diff) {
      const lineDiffs = last(list);
      if (lineDiffs.length && last(lineDiffs)[0] === diff[0]) {
        last(lineDiffs)[1] += diff[1];
      } else {
        lineDiffs.push(diff);
      }
    }

    function cleanDiffs(list) {
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.length >= 2 && /^( +|\t+|\u00a0+)$/.test(entry[0][1] + entry[1][1])) {
          entry.splice(0, 2, entry[1], entry[0]);
        }
      }
    }

    for (let j = 0; j < diffs.length; j++) {
      const diff = diffs[j];
      const segs = diff[1].split('\n');
      for (let k = 0; k < segs.length; k++) {
        if (diff[0] === 0) balanceDiffs(-1);
        if (k > 0) {
          switch (diff[0]) {
            case 0:
              pushDiff(leftDiffs, [false, '']);
              pushDiff(rightDiffs, [false, '']);
              break;
            case -1:
              pushDiff(leftDiffs, [true, '']);
              break;
            case 1:
              pushDiff(rightDiffs, [true, '']);
              break;
          }
          if (diff[0] <= 0) leftDiffs.push([]);
          if (diff[0] >= 0) rightDiffs.push([]);
        }
        if (diff[0] <= 0) pushDiff(leftDiffs, [diff[0] !== 0, escapeHtml(segs[k])]);
        if (diff[0] >= 0) pushDiff(rightDiffs, [diff[0] !== 0, escapeHtml(segs[k])]);
      }
    }
    cleanDiffs(leftDiffs);
    cleanDiffs(rightDiffs);
    balanceDiffs(Infinity);

    return [leftDiffs, rightDiffs];
  }

  function escapeHtml(value) {
    // Escape diff results to match the escaping done by the syntax highlighter, so that the segment
    // lengths will line up correctly.  Check against escapeHTML in
    // https://github.com/highlightjs/highlight.js/blob/master/src/lib/utils.js.
    return value.replace(/&/gm, '&amp;').replace(/</gm, '&lt;').replace(/>/gm, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  }

  // Diff the four versions of a file involved in comparing two revisions that may have different
  // bases.  The head-to-head diff ignores whitespace unless told otherwise; the others derive
  // unchanged line ranges for base change analysis.
  function composeLineDiffs(files) {
    const lineDiffs = {};
    for (const [name, args] of Object.entries(listLineDiffs(files))) {
      lineDiffs[name] = diffLines(...args);
    }
    return lineDiffs;
  }

  // The arguments to diffLines for each of composeLineDiffs' diffs, by name.
  function listLineDiffs({left, right, leftBase, rightBase, normalizeHeadWhitespace = true}) {
    return {
      leftHeadToRightHead: [left, right, {normalizeWhitespace: normalizeHeadWhitespace}],
      leftBaseToLeftHead: [leftBase, left, {deriveUnchangedRanges: true}],
      rightBaseToRightHead: [rightBase, right, {deriveUnchangedRanges: true}],
      leftBaseToRightBase: [leftBase, rightBase, {deriveUnchangedRanges: true}]
    };
  }

  function haveBaseChangesOnly(blocks) {
    return blocks.every(block => block.op === 'keep' || block.quals.base);
  }

  // Determine whether the differences between two revisions of a file come only from changes to
  // their bases, and whether the right revision is missing any of the right base's changes.  Takes
  // the four file contents as strings (null for a missing file) and resolves to the values
  // Reviewable stores as the file's basemap.  If given, pause is awaited before each of the line
  // diffs, which can each take up to a second, so that callers can let other work run in between.
  async function computeBaseChanges(
    {left, right, leftBase, rightBase}, {pause = () => undefined} = {}
  ) {
    left = left || '';
    right = right || '';
    // Align the heads by exact text: ignoring whitespace reads better in a displayed diff, but can
    // pair lines carried over from unrelated base lines, which then pass for base changes.
    const lineDiffs = {};
    const diffs =
      listLineDiffs({left, right, leftBase, rightBase, normalizeHeadWhitespace: false});
    for (const [name, args] of Object.entries(diffs)) {
      await pause();
      lineDiffs[name] = diffLines(...args);
    }
    // Exactly aligned lines are identical, so the significant whitespace doesn't matter here.
    const blocks = composeBlocks(
      lineDiffs, left ? left.split('\n') : [], right ? right.split('\n') : [], 'all');
    return {
      baseChangesOnly: haveBaseChangesOnly(blocks),
      baseChangesMissing: areBaseChangesMissing(lineDiffs)
    };
  }

  // Files whose contents differ by at most this fraction of their length can be renames.
  const RENAME_DISTANCE_THRESHOLD = 0.45;

  // The most pairs of files to run line diffs on when matching renamed files by content, unless the
  // caller sets its own budget.
  const DEFAULT_RENAME_DIFF_BUDGET = 100;

  // Matching renamed files by content encodes each distinct line as a character other than \0.
  const MAX_RENAME_LINE_CODES = 0xffff;

  // The most lines that matching renamed files by content looks up to count the lines pairs of
  // files share, about four seconds' worth, past which it leaves the files unmatched.
  const MAX_RENAME_LINE_LOOKUPS = 1e8;

  // Pair up removed and added files whose blobs are identical, the cheap first step of matching
  // renamed files.  Takes items of the form {key, action: 'added' | 'removed', sha, type} and returns
  // the filemap so far, which maps each paired file's key to the other file's item, along with the
  // files left to match by content.  Submodules are only ever matched by sha.
  function matchRenamedFilesBySha(files) {
    const filemap = {};
    const addedFilesBySha = {};
    files.forEach(file => {
      if (file.action === 'added') addedFilesBySha[file.sha] = file;
    });
    files.forEach(file => {
      if (file.action !== 'removed') return;
      const addedFile = addedFilesBySha[file.sha];
      if (addedFile && addedFile.type === file.type) {
        filemap[addedFile.key] = file;
        filemap[file.key] = addedFile;
        delete addedFilesBySha[file.sha];
      }
    });
    const remaining = files.filter(file => !(file.key in filemap) && file.type !== 'commit');
    return {
      filemap,
      added: remaining.filter(file => file.action === 'added'),
      removed: remaining.filter(file => file.action === 'removed')
    };
  }

  // Pair up the remaining removed and added files whose contents are similar enough, most similar
  // first, and add them to the filemap.  Takes the result of matchRenamedFilesBySha and a function
  // that returns a file's contents, or a promise for them, or null to leave the file out.  It's
  // called for one file at a time, and only the file's lines are kept, encoded to a character each,
  // so that callers can let go of the contents.  Every removed file is compared with every added
  // one, but only pairs that share enough lines get a line diff.  If more than diffBudget pairs do,
  // only the ones sharing the most lines get a line diff, and the rest are left unmatched, as
  // matching without a line diff would pair up the wrong files.  Files are also left unmatched if
  // they bring the distinct lines read so far past what can be encoded, and all of them are left
  // unmatched if counting the lines that pairs share would take too long.  If given, pause is
  // awaited between steps, so that callers can let other work run in between.
  async function matchRenamedFilesByContent(
    {filemap, added, removed}, readContents,
    {diffBudget = DEFAULT_RENAME_DIFF_BUDGET, pause = () => undefined} = {}
  ) {
    // Nothing can match without a line diff, so there's no point reading files without a budget.
    if (!added.length || !removed.length || !diffBudget) return filemap;
    // Encode each line, ignoring whitespace, as a single character so that line diffs run on
    // strings.  Returns undefined once there are no characters left.
    const lineCodes = new Map();
    function munge(text) {
      const chars = [], newLines = [];
      let lineStart = 0, lineEnd = -1;
      while (lineEnd < text.length - 1) {
        lineEnd = text.indexOf('\n', lineStart);
        if (lineEnd === -1) lineEnd = text.length - 1;
        const line = text.substring(lineStart, lineEnd + 1).replace(WHITESPACE_REGEX, '');
        lineStart = lineEnd + 1;
        let charCode = lineCodes.get(line);
        if (charCode === undefined) {
          if (lineCodes.size >= MAX_RENAME_LINE_CODES) {
            // Give back the codes this file took, so that it doesn't crowd out the files after it.
            for (const newLine of newLines) lineCodes.delete(newLine);
            return;
          }
          charCode = lineCodes.size + 1;
          lineCodes.set(line, charCode);
          newLines.push(line);
        }
        chars.push(String.fromCharCode(charCode));
      }
      return chars.join('');
    }
    // Count each file's lines, so that pairs can be ruled out without running the line diff.
    function countLines(text) {
      const counts = new Map();
      // Count code units rather than iterating, which would join surrogate pairs into one line.
      for (let i = 0; i < text.length; i++) {
        const char = text.charCodeAt(i);
        counts.set(char, (counts.get(char) || 0) + 1);
      }
      return counts;
    }
    function countSharedLines(counts, otherCounts) {
      if (counts.size > otherCounts.size) [counts, otherCounts] = [otherCounts, counts];
      let shared = 0;
      counts.forEach((count, char) => {
        shared += Math.min(count, otherCounts.get(char) || 0);
      });
      return shared;
    }
    const encodedFiles = new Map();
    for (const file of added.concat(removed)) {
      await pause();
      const contents = await readContents(file);
      if (contents === null || contents === undefined) continue;
      const text = munge(contents);
      // Once out of characters, files with lines not seen before are left unmatched.
      if (text === undefined) continue;
      // Empty files have no lines to compare, so only identical blobs can match them.
      if (text) encodedFiles.set(file, {text, counts: countLines(text)});
    }
    const addedFiles = added.filter(file => encodedFiles.has(file));
    const removedFiles = removed.filter(file => encodedFiles.has(file));
    // Files whose lengths differ too much can't be renames, whatever lines they share.
    function haveCloseLengths(text, otherText) {
      return Math.abs(text.length - otherText.length) /
        Math.max(text.length, otherText.length) <= RENAME_DISTANCE_THRESHOLD;
    }
    // Counting shared lines looks up each distinct line of the smaller file in the other, so add
    // those up first, which is cheap, rather than let the budget of line diffs bound only them.
    let lineLookups = 0;
    for (const addedFile of addedFiles) {
      await pause();
      const {text: addedText, counts: addedCounts} = encodedFiles.get(addedFile);
      for (const removedFile of removedFiles) {
        const {text: removedText, counts: removedCounts} = encodedFiles.get(removedFile);
        if (!haveCloseLengths(addedText, removedText)) continue;
        lineLookups += Math.min(addedCounts.size, removedCounts.size);
      }
      if (lineLookups > MAX_RENAME_LINE_LOOKUPS) return filemap;
    }
    // The pairs to run line diffs on.  Once there are more than the budget allows, they're kept
    // sorted by the lower bound on their distance, so that only the most promising ones remain.
    const candidates = [];
    let overBudget = false;
    for (const addedFile of addedFiles) {
      await pause();
      const {text: addedText, counts: addedCounts} = encodedFiles.get(addedFile);
      for (const removedFile of removedFiles) {
        const {text: removedText, counts: removedCounts} = encodedFiles.get(removedFile);
        if (!haveCloseLengths(addedText, removedText)) continue;
        const denominator = Math.max(removedText.length, addedText.length);
        // Every line the two files don't share takes at least one edit, so this is a lower bound on
        // the distance and skipping pairs above the threshold doesn't change the result.
        const sharedLines = countSharedLines(addedCounts, removedCounts);
        const minDistance = (denominator - sharedLines) / denominator;
        if (minDistance > RENAME_DISTANCE_THRESHOLD) continue;
        const candidate = {removedFile, addedFile, minDistance};
        if (candidates.length < diffBudget) {
          candidates.push(candidate);
          continue;
        }
        if (!overBudget) {
          // A stable sort, so that equally close pairs keep their order.
          candidates.sort((a, b) => a.minDistance - b.minDistance);
          overBudget = true;
        }
        if (!(minDistance < last(candidates).minDistance)) continue;
        // Insert after any equally close pairs, for the same reason.
        const index =
          sortedIndex(candidates, minDistance, {iteratee: pair => pair.minDistance, after: true});
        candidates.splice(index, 0, candidate);
        candidates.pop();
      }
    }
    // Keep the pairs close enough to be renames in place, as there can be very many of them.
    let numPairs = 0;
    for (const candidate of candidates) {
      await pause();
      const removedText = encodedFiles.get(candidate.removedFile).text;
      const addedText = encodedFiles.get(candidate.addedFile).text;
      candidate.distance = dmp.diff_levenshtein(dmp.diff_main(removedText, addedText, false)) /
        Math.max(removedText.length, addedText.length);
      if (candidate.distance <= RENAME_DISTANCE_THRESHOLD) candidates[numPairs++] = candidate;
    }
    candidates.length = numPairs;
    // A stable sort, so that equally distant pairs keep their order.
    candidates.sort((a, b) => a.distance - b.distance);
    candidates.forEach(pair => {
      if (pair.addedFile.key in filemap || pair.removedFile.key in filemap) return;
      filemap[pair.addedFile.key] = pair.removedFile;
      filemap[pair.removedFile.key] = pair.addedFile;
    });
    return filemap;
  }

  // Decode a raw blob as text using the charset GitHub declares for it, falling back to lossy
  // decoding for content that isn't valid in that encoding, which then counts as binary.
  function decodeBlob(bytes, contentType) {
    const match = (contentType || '').match(/;\s*charset\s*=\s*("?)([^;"\s]+)\1/i);
    const encoding = match && match[2] || 'utf-8';
    try {
      return {content: new TextDecoder(encoding, {fatal: true}).decode(bytes), binary: false};
    } catch {
      // Assume it failed due to an encoding error or because it doesn't recognize the encoding.
      // If it was for some other reason it'll likely fail again immediately just below.
      return {content: new TextDecoder(encoding).decode(bytes), binary: true};
    }
  }

  function last(array) {
    return array[array.length - 1];
  }

  // Find the lowest index at which value could be inserted into a sorted array of numbers, or the
  // highest if after is set.  The array can also be sorted by the numbers iteratee maps it to.
  function sortedIndex(array, value, {iteratee = item => item, after = false} = {}) {
    let low = 0, high = array.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const item = iteratee(array[middle]);
      if (item < value || after && item === value) low = middle + 1; else high = middle;
    }
    return low;
  }

  function haveEqualQuals(quals, otherQuals, ignoredQual) {
    const names = Object.keys(quals).filter(name => name !== ignoredQual);
    const otherNames = Object.keys(otherQuals).filter(name => name !== ignoredQual);
    return names.length === otherNames.length &&
      names.every(name => Object.hasOwn(otherQuals, name) && quals[name] === otherQuals[name]);
  }

  return {
    WHITESPACE_REGEX, composeLineDiffs, areBaseChangesMissing, composeBlocks, computeBaseChanges,
    decodeBlob, escapeHtml, matchRenamedFilesBySha, matchRenamedFilesByContent
  };
});
