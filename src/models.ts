/**
 * Models of the normalizers that actually run in production stacks.
 *
 * These are reimplementations, not wrappers. Wrapping `node:path` would tie the
 * report to whatever Node version happens to be installed, would drag in the
 * drive letter and UNC handling that has nothing to do with URL paths, and would
 * make the win32 reading unavailable to anyone running this in a browser. The
 * test suite pins each model against the real `node:path` function over a corpus
 * instead, so the model stays honest without the runtime coupling.
 *
 * Every model renders its result with `/` as the separator, because the question
 * being asked is whether two normalizers disagree about the meaning of a path,
 * not about how they spell one.
 */

import { removeDotSegments } from './rfc3986.js';
import type { NormalizerId, NormalizerModel } from './types.js';

/**
 * The segment walk shared by the posix and win32 models.
 *
 * `allowAboveRoot` is the flag that produces the first of the two divergences
 * from the RFC. When a path is absolute the walk drops a parent reference it
 * cannot satisfy, matching the RFC's clamping. When the path is relative it
 * keeps the reference instead, so `a/../../b` becomes `../b` here and `/b` under
 * the RFC. Neither is unreasonable, and that is the problem: whichever one your
 * authorization check happens to import decides whether the request escaped.
 *
 * The `..` on top of the stack is checked before popping. Without that check a
 * second parent reference would cancel the first one out and `../../a` would
 * collapse to `a`, which no real implementation does.
 */
function walkSegments(parts: readonly string[], allowAboveRoot: boolean): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      const top = out[out.length - 1];
      if (out.length > 0 && top !== '..') out.pop();
      else if (allowAboveRoot) out.push('..');
      continue;
    }
    out.push(part);
  }
  return out;
}

/**
 * Reassemble a walked path the way Node's normalizers do.
 *
 * The trailing slash rule here is the second divergence from the RFC. Node
 * preserves a trailing slash only when the original string had one, so
 * `/pages/2024/..` becomes `/pages`. The RFC turns the same input into
 * `/pages/`, because case C replaces the `/..` prefix with `/` and that slash is
 * then moved to the output. For an origin serving a directory listing at
 * `/pages/` and a file at `/pages`, those are two different resources.
 */
function assemble(walked: readonly string[], absolute: boolean, trailingSlash: boolean): string {
  const joined = walked.join('/');
  if (joined === '') {
    if (absolute) return '/';
    return trailingSlash ? './' : '.';
  }
  const body = trailingSlash ? `${joined}/` : joined;
  return absolute ? `/${body}` : body;
}

function isSeparator(char: string | undefined, separators: string): boolean {
  return char !== undefined && separators.includes(char);
}

function normalizeWithSeparators(path: string, separators: string): string {
  if (path.length === 0) return '.';
  const absolute = isSeparator(path[0], separators);
  const trailingSlash = isSeparator(path[path.length - 1], separators);
  const parts = splitOnAny(path, separators);
  return assemble(walkSegments(parts, !absolute), absolute, trailingSlash);
}

function splitOnAny(path: string, separators: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (const char of path) {
    if (separators.includes(char)) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** Models `path.posix.normalize` for paths without a drive letter. */
export function posixNormalize(path: string): string {
  return normalizeWithSeparators(path, '/');
}

/**
 * Models `path.win32.normalize` for paths that are neither UNC nor rooted at a
 * drive letter, rendered with forward slashes.
 *
 * The interesting property is that this function treats a backslash as a
 * separator and the posix one does not. A path like `a\..\..\etc` is a single
 * opaque segment to every posix reading and a three level climb to this one, so
 * the number of segments in a path depends on which platform module the code
 * doing the authorization check happened to import. That is not a hypothetical:
 * `import path from 'node:path'` resolves to the win32 module on Windows and the
 * posix module everywhere else, so the same source file behaves differently on a
 * developer laptop and on a Linux container.
 */
export function win32Normalize(path: string): string {
  return normalizeWithSeparators(path, '/\\');
}

/**
 * Percent decode the characters that change segment structure, then normalize.
 *
 * Only the dot, the slash and the backslash are decoded. A full
 * `decodeURIComponent` would throw on a lone percent sign and would introduce
 * characters that have no bearing on segment structure, and this model exists to
 * answer one question: does the path mean something different to a consumer that
 * decodes before it normalizes? Reverse proxies, several web frameworks, and
 * most static file handlers do exactly that, which is why `%2e%2e%2f` is one of
 * the oldest traversal payloads there is.
 */
export function decodeThenPosixNormalize(path: string): string {
  return posixNormalize(decodeStructuralEscapes(path));
}

export function decodeStructuralEscapes(path: string): string {
  return path.replace(/%(2[eEfF]|5[cC])/g, (_match, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return String.fromCharCode(code);
  });
}

/**
 * The one line sanitizer: delete every occurrence of the three character
 * sequence and call the result clean.
 *
 * This is the model that matters most in this file. It is wrong in a way that
 * creates traversal rather than failing to remove it, and it is wrong on inputs
 * that contain no parent reference at all. See the arbiter's manufactured
 * traversal rule, which fires on this model whether or not the caller declared
 * it as part of their stack.
 */
export function stripParentRefs(path: string): string {
  return path.replace(/\.\.\//g, '');
}

/**
 * The same idea applied until it stops changing, which is the usual response to
 * discovering that the single pass version can be defeated.
 *
 * It closes the manufacturing hole and opens a different one: it deletes text
 * that was never a dot segment, so a directory legitimately named `....` is
 * removed from the path along with the traversal, and the request is served from
 * somewhere the caller never named.
 */
export function stripToFixpoint(path: string): string {
  let out = path;
  let previous = '';
  while (out !== previous) {
    previous = out;
    out = out.replace('../', '');
  }
  return out;
}

/**
 * Split on the separator, drop every dot segment, join back.
 *
 * Common in hand rolled upload and static file handlers. It never manufactures a
 * traversal, and it never applies one either: `public/../../etc` becomes
 * `public/etc`, so the check reports a path inside the document root while the
 * attacker learns that this endpoint simply ignores parent references.
 */
export function splitFilterJoin(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment !== '.' && segment !== '..')
    .join('/');
}

/**
 * The full model set, in report order.
 *
 * Roles are assigned by whether disagreement means the path is ambiguous or the
 * implementation is broken. The first four are faithful readings of some
 * defensible rule, so disagreement among them is a property of the input. The
 * last three are bugs that ship, modelled so the report can name them.
 */
export const MODELS: readonly NormalizerModel[] = [
  {
    id: 'rfc3986',
    title: 'RFC 3986 remove_dot_segments',
    role: 'reference',
    note: 'Section 5.2.4 applied exactly, which is what a conforming URI resolver uses.',
    normalize: removeDotSegments,
  },
  {
    id: 'posix-normalize',
    title: 'posix normalize',
    role: 'panel',
    note: 'Models path.posix.normalize, the normalizer most server code reaches for.',
    normalize: posixNormalize,
  },
  {
    id: 'win32-normalize',
    title: 'win32 normalize',
    role: 'panel',
    note: 'Models path.win32.normalize, which treats a backslash as a separator.',
    normalize: win32Normalize,
  },
  {
    id: 'decode-then-posix',
    title: 'percent decode, then posix normalize',
    role: 'panel',
    note: 'Models a proxy or framework that decodes the path before it normalizes it.',
    normalize: decodeThenPosixNormalize,
  },
  {
    id: 'strip-parent-refs',
    title: 'single pass strip of parent references',
    role: 'advisory',
    note: 'Models the one line regular expression sanitizer, which can create traversal.',
    normalize: stripParentRefs,
  },
  {
    id: 'strip-to-fixpoint',
    title: 'strip parent references until stable',
    role: 'advisory',
    note: 'Models the loop written after the single pass version was defeated.',
    normalize: stripToFixpoint,
  },
  {
    id: 'split-filter-join',
    title: 'split, drop dot segments, join',
    role: 'advisory',
    note: 'Models the hand rolled sanitizer that deletes parent references instead of applying them.',
    normalize: splitFilterJoin,
  },
];

const BY_ID = new Map<NormalizerId, NormalizerModel>(MODELS.map((model) => [model.id, model]));

export function modelById(id: NormalizerId): NormalizerModel | undefined {
  return BY_ID.get(id);
}

/** The default panel: the reference plus every faithful reading. */
export const DEFAULT_PANEL: readonly NormalizerId[] = MODELS.filter(
  (model) => model.role === 'reference' || model.role === 'panel',
).map((model) => model.id);
