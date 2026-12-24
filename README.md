This is a fork of [diff-match-patch](https://github.com/google/diff-match-patch) that retains only the diff part of the JavaScript code, and incorporates some tweaks that are probably not useful upstream.

It also includes `blocks.js`, the line-level diffing, base change analysis and renamed file matching that Reviewable runs both in its diff worker and on its server.  Load it with `require('diff/blocks.js')` in Node, or with `importScripts` after `diff.js` in a worker, where it's exposed as the `diffBlocks` global.  Run its tests with `yarn test`.
