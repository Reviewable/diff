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
