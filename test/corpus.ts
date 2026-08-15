/**
 * One corpus, shared by the property tests.
 *
 * It mixes ordinary paths with the shapes that break naive normalizers, because
 * a property that only holds on adversarial input is not a property, and one
 * that only holds on ordinary input is not worth asserting.
 */
export const CORPUS: readonly string[] = [
  '',
  '.',
  '..',
  '/',
  './',
  '../',
  '/.',
  '/..',
  'a',
  '/a',
  'a/b',
  '/a/b/c',
  '/a/b/c/',
  '/static/js/app.js',
  '/a/./b',
  '/a/../b',
  '/a/b/..',
  '/a/b/.',
  '/a/b/../',
  'a/../b',
  'a/../../b',
  '/a/../../b',
  '/../a',
  '/../../a',
  'mid/content=5/../6',
  '/a/b/c/./../../g',
  '//a//b',
  '/a//b',
  '/a/..//b',
  '...',
  '....',
  '..../',
  '....//',
  '/tmp/....//x',
  '..a/b',
  '/a/..b',
  '..bashrc',
  '..-old/x',
  'a\\..\\b',
  '..\\a',
  '/a/..\\../b',
  '%2e%2e/a',
  '%2E%2E/a',
  '..%2f..%2fetc',
  '%2e%2e%2f%2e%2e%2fetc',
  '/a/..;/b',
  '.. /x',
  '/uploads/../../etc/passwd',
  'public/../../etc/passwd',
  '/a/b/../../../../c',
  '././././a',
  '/./././a',
  '../../../../../../etc/passwd',
  'a/./b/../c/',
  '/%2e%2e/%2e%2e/',
];

/** The corpus entries that a win32 normalizer would read as UNC or device rooted. */
export function isUncShaped(path: string): boolean {
  return /^[/\\]{2}/.test(path) || /^[A-Za-z]:/.test(path);
}
