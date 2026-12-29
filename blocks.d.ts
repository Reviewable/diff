export interface BaseChanges {
  /** Whether every difference between the two revisions comes from changes to their bases. */
  baseChangesOnly: boolean;
  /** Whether the right revision is missing some of its base's changes. */
  baseChangesMissing: boolean;
}

/**
 * Compares two revisions of a file that may have different bases, given the four file contents
 * (null for a missing file).
 */
export function computeBaseChanges(files: {
  left: string | null;
  right: string | null;
  leftBase: string | null;
  rightBase: string | null;
}, options?: {
  /** Awaited before each of the line diffs, which can each take up to a second. */
  pause?: () => unknown;
}): Promise<BaseChanges>;

/**
 * Decodes a raw blob as text using the charset in its content type, falling back to lossy decoding
 * (and flagging the blob as binary) for content that isn't valid in that encoding.
 */
export function decodeBlob(
  bytes: ArrayBuffer | Uint8Array, contentType: string | undefined
): {content: string; binary: boolean};

export interface RenameCandidate {
  key: string;
  action: 'added' | 'removed';
  sha: string;
  type?: string;
}

export interface RenameMatching<T extends RenameCandidate> {
  /** Maps each matched file's key to the item of the file it was matched with. */
  filemap: Record<string, T>;
  /** Added files still to match by content. */
  added: T[];
  /** Removed files still to match by content. */
  removed: T[];
}

/**
 * Pairs up removed and added files with identical blobs, leaving the rest (except submodules) to
 * match by content.
 */
export function matchRenamedFilesBySha<T extends RenameCandidate>(files: T[]): RenameMatching<T>;

export interface RenameMatchingOptions {
  /**
   * The most pairs of files to run line diffs on, 100 by default.  If more pairs share enough lines
   * to be renames, only the ones sharing the most lines get a line diff, and the rest are left
   * unmatched.
   */
  diffBudget?: number;
  /** Awaited before reading each file, comparing each added file and running each line diff. */
  pause?: () => unknown;
}

/**
 * Pairs up the remaining removed and added files with similar enough contents, most similar first,
 * and returns the completed filemap.  Reads one file at a time, keeping only its lines encoded to a
 * character each; readContents can return null to leave a file out.  Compares every removed file
 * with every added one, but runs line diffs only on pairs that share enough lines, and only on the
 * most promising ones past the budget.  A pair only matches after a line diff, and files are left
 * unmatched if they bring the distinct lines read so far past 65,535, and all files are left
 * unmatched if counting the lines that pairs share would take over 100 million lookups.
 */
export function matchRenamedFilesByContent<T extends RenameCandidate>(
  matching: RenameMatching<T>,
  readContents: (file: T) => string | null | undefined | Promise<string | null | undefined>,
  options?: RenameMatchingOptions
): Promise<Record<string, T>>;
