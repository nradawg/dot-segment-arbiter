/**
 * RFC 3986 section 5.2.4, remove_dot_segments, implemented as written.
 *
 * The structure below mirrors the RFC's own prose: an input buffer, an output
 * buffer, and five ordered cases labelled A through E. That shape is not the
 * shortest way to write this, and a segment based rewrite would be easier to
 * read. It is kept because the ordering of the cases is the whole specification.
 * Case A only matches a leading `../` or `./`, case C only matches when `..` is
 * a complete segment, and case E moves one segment with its preceding slash.
 * Any rewrite that reorders or merges those cases produces a different function
 * on some input, and the point of this file is to be auditable against the
 * document line by line rather than to be clever.
 *
 * One deviation from the letter of the RFC: the output buffer is an array of
 * moved pieces rather than a string. Case C says to remove the last segment and
 * its preceding slash, and every piece pushed by case E is exactly one segment
 * with its preceding slash, so popping the array is the same operation. It is
 * also constant time, where a `lastIndexOf` scan of a string output buffer makes
 * the whole function quadratic on a path built from many short segments followed
 * by many parent references.
 */

/** The five cases of the RFC's loop, labelled as the document labels them. */
export type RfcStep = 'A' | 'B' | 'C' | 'D' | 'E';

export interface RfcStepRecord {
  readonly step: RfcStep;
  /** The prefix of the input buffer this step consumed. */
  readonly consumed: string;
  /** What case E appended to the output buffer, or the empty string. */
  readonly moved: string;
  /** What case C removed from the output buffer, or null when it removed nothing. */
  readonly popped: string | null;
  /** True when case C fired with an empty output buffer, so nothing was removed. */
  readonly underflow: boolean;
  readonly outputAfter: string;
}

export interface RfcRun {
  readonly input: string;
  readonly output: string;
  readonly steps: readonly RfcStepRecord[];
  /**
   * Count of case C applications that had no segment to remove.
   *
   * This is the number the RFC output cannot show you. The grammar clamps a
   * climb above the base to a no op, so `/../../etc/passwd` and `/etc/passwd`
   * produce the same string, and only this counter distinguishes a request that
   * tried to leave the base from one that never asked.
   */
  readonly absorbedEscapes: number;
  /** Count of case C applications that actually removed a segment. */
  readonly pops: number;
}

/**
 * Run the grammar and keep a record of every step.
 *
 * The trace exists because the interesting properties of this function are not
 * visible in its return value. An absorbed escape leaves no mark on the output
 * string, so the only way to report one honestly is to observe it happening.
 */
export function traceRemoveDotSegments(path: string): RfcRun {
  let input = path;
  const output: string[] = [];
  const steps: RfcStepRecord[] = [];
  let absorbedEscapes = 0;
  let pops = 0;

  const record = (
    step: RfcStep,
    consumed: string,
    moved: string,
    popped: string | null,
    underflow: boolean,
  ): void => {
    steps.push({ step, consumed, moved, popped, underflow, outputAfter: output.join('') });
  };

  while (input.length > 0) {
    // Case A. A leading `../` or `./` is dropped outright. This is why the RFC
    // result of a relative path never begins with a parent reference: the
    // grammar throws the climb away instead of preserving it, which is the
    // opposite of what every posix style normalizer does.
    if (input.startsWith('../')) {
      input = input.slice(3);
      record('A', '../', '', null, false);
      continue;
    }
    if (input.startsWith('./')) {
      input = input.slice(2);
      record('A', './', '', null, false);
      continue;
    }

    // Case B. `/./` collapses to `/`. Slicing two characters leaves the slash in
    // place, which is exactly the replacement the RFC describes and avoids
    // rebuilding the remaining input on every step.
    if (input.startsWith('/./')) {
      input = input.slice(2);
      record('B', '/./', '', null, false);
      continue;
    }
    if (input === '/.') {
      input = '/';
      record('B', '/.', '', null, false);
      continue;
    }

    // Case C. `/../` collapses to `/` and removes the last segment already
    // moved. The `..` has to be a complete segment: `/..a/` is an ordinary
    // segment and falls through to case E, which is the check that a regular
    // expression over the three character sequence gets wrong.
    if (input.startsWith('/../')) {
      input = input.slice(3);
      const popped = output.pop() ?? null;
      if (popped === null) absorbedEscapes += 1;
      else pops += 1;
      record('C', '/../', '', popped, popped === null);
      continue;
    }
    if (input === '/..') {
      input = '/';
      const popped = output.pop() ?? null;
      if (popped === null) absorbedEscapes += 1;
      else pops += 1;
      record('C', '/..', '', popped, popped === null);
      continue;
    }

    // Case D. A bare `.` or `..` with nothing after it is dropped. Note that the
    // output buffer is untouched here even for `..`, so `..` normalizes to the
    // empty string rather than to a parent reference.
    if (input === '.' || input === '..') {
      const consumed = input;
      input = '';
      record('D', consumed, '', null, false);
      continue;
    }

    // Case E. Move one segment, including its leading slash when it has one, up
    // to but not including the next slash. An empty segment (from a doubled
    // slash) is a real segment here and is moved as `/`, which is why the RFC
    // preserves `//` where a posix normalizer collapses it.
    const from = input.startsWith('/') ? 1 : 0;
    const next = input.indexOf('/', from);
    const end = next === -1 ? input.length : next;
    const piece = input.slice(0, end);
    output.push(piece);
    input = input.slice(end);
    record('E', piece, piece, null, false);
  }

  return { input: path, output: output.join(''), steps, absorbedEscapes, pops };
}

/**
 * The RFC 3986 result for a path.
 *
 * This is the honest answer to "what does the standard say", and it is exported
 * on its own because there are legitimate callers who want it: a URI resolver
 * implementing section 5.3 needs exactly this string. It is not the answer to
 * "is this path safe", which is what `canonicalize` is for.
 */
export function removeDotSegments(path: string): string {
  return traceRemoveDotSegments(path).output;
}
