export interface BaseChanges {
  /** Whether every difference between the two revisions comes from changes to their bases. */
  baseChangesOnly: boolean;
  /** Whether the right revision is missing some of its base's changes. */
  baseChangesMissing: boolean;
}

export type SignificantWhitespace = 'all' | 'leading' | 'none';

/**
 * Compares two revisions of a file that may have different bases, given the four file contents
 * (null for a missing file).
 */
export function computeBaseChanges(files: {
  left: string | null;
  right: string | null;
  leftBase: string | null;
  rightBase: string | null;
  significantWhitespace?: SignificantWhitespace;
}): BaseChanges;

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

/**
 * Pairs up the remaining removed and added files with similar enough contents, most similar first,
 * and returns the completed filemap.  Compares every removed file with every added one.
 */
export function matchRenamedFilesByContent<T extends RenameCandidate>(
  matching: RenameMatching<T>, readContents: (file: T) => string
): Record<string, T>;
