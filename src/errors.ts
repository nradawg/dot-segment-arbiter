/**
 * Error types.
 *
 * There are exactly two, and the split is deliberate. `InvalidPathInputError`
 * means the argument is not something remove_dot_segments is defined over at
 * all, so no reading of it exists. `PathRefusedError` means the input parsed
 * fine and the module understood it well enough to know that returning any
 * single string would be a lie. Callers almost always want to handle those two
 * cases differently: the first is a bug in the caller, the second is usually an
 * attack or a misconfigured stack, and it carries the full arbitration so it can
 * be logged in a form a human can act on.
 */

import type { Arbitration } from './types.js';

/**
 * Why a path was refused. Each reason is independently sufficient, and
 * `canonicalize` reports the most specific one that applies rather than the
 * first one found, so that the message names the sharpest problem.
 */
export type RefusalReason =
  | 'manufactured-traversal'
  | 'unarbitrable-segment'
  | 'absorbed-escape'
  | 'panel-divergence';

export class InvalidPathInputError extends Error {
  override readonly name = 'InvalidPathInputError';

  constructor(message: string) {
    super(message);
  }
}

export class PathRefusedError extends Error {
  override readonly name = 'PathRefusedError';
  readonly reason: RefusalReason;
  readonly path: string;
  readonly arbitration: Arbitration;

  constructor(reason: RefusalReason, path: string, arbitration: Arbitration, message: string) {
    super(message);
    this.reason = reason;
    this.path = path;
    this.arbitration = arbitration;
  }
}

/**
 * The path argument is checked before anything else touches it.
 *
 * The NUL check matters more than it looks. Most consumers downstream truncate
 * at the first NUL, so an authorization check that runs on the whole string is
 * checking a different path than the one the filesystem opens. That is a split
 * brain the arbitration cannot model, because the two readings do not even share
 * an input, so it is rejected here rather than reported as a divergence.
 */
export function assertUsablePath(path: unknown): asserts path is string {
  if (typeof path !== 'string') {
    throw new InvalidPathInputError(
      `Expected the path to be a string, but received ${describeType(path)}. ` +
        'RFC 3986 remove_dot_segments is defined over characters, so coercing a non string value here ' +
        'would quietly normalize text like "undefined" or "[object Object]" into a plausible looking path ' +
        'and hand it to whatever runs next. ' +
        'Pass the raw path component as a string, or reject the request before it reaches this call.',
    );
  }

  const nul = path.indexOf('\u0000');
  if (nul !== -1) {
    throw new InvalidPathInputError(
      `Refusing a path that contains a NUL character at index ${nul}. ` +
        'Most consumers downstream of this check (the filesystem, the majority of system calls, and ' +
        'several logging pipelines) stop at the first NUL, so the path they act on is a prefix of the ' +
        'path checked here and everything after the NUL is invisible to the check. ' +
        'Reject the request at the edge, because a legitimate path component never contains a NUL.',
    );
  }
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a value of type ${typeof value}`;
}
