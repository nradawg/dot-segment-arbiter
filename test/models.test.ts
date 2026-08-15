import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PANEL,
  MODELS,
  decodeStructuralEscapes,
  decodeThenPosixNormalize,
  modelById,
  posixNormalize,
  splitFilterJoin,
  stripParentRefs,
  stripToFixpoint,
  win32Normalize,
} from '../src/index.js';
import { CORPUS, isUncShaped } from './corpus.js';

describe('the posix model', () => {
  it('matches path.posix.normalize across the corpus', () => {
    // The models are reimplementations so that the report does not depend on the
    // installed Node version or on running outside a browser. This test is what
    // keeps that decision honest.
    for (const input of CORPUS) {
      expect(posixNormalize(input)).toBe(path.posix.normalize(input));
    }
  });

  it('absorbs a parent reference at the root and keeps one in a relative path', () => {
    expect(posixNormalize('/../a')).toBe('/a');
    expect(posixNormalize('../a')).toBe('../a');
  });

  it('stacks parent references instead of cancelling them against each other', () => {
    expect(posixNormalize('../../a')).toBe('../../a');
    expect(posixNormalize('a/../../b')).toBe('../b');
  });

  it('drops the trailing slash that the RFC keeps after a parent reference', () => {
    expect(posixNormalize('/a/b/..')).toBe('/a');
  });

  it('collapses repeated separators', () => {
    expect(posixNormalize('/a//b')).toBe('/a/b');
  });

  it('leaves a backslash as an ordinary character', () => {
    expect(posixNormalize('a\\..\\b')).toBe('a\\..\\b');
  });
});

describe('the win32 model', () => {
  it('matches path.win32.normalize across the corpus, separators aside', () => {
    for (const input of CORPUS) {
      if (isUncShaped(input)) continue;
      const expected = path.win32.normalize(input).split('\\').join('/');
      expect(win32Normalize(input)).toBe(expected);
    }
  });

  it('reads a backslash as a separator, so the segment count depends on the import', () => {
    expect(win32Normalize('a\\..\\b')).toBe('b');
    expect(posixNormalize('a\\..\\b')).toBe('a\\..\\b');
  });

  it('agrees with the posix model whenever the path has no backslash', () => {
    for (const input of CORPUS) {
      if (input.includes('\\') || isUncShaped(input)) continue;
      expect(win32Normalize(input)).toBe(posixNormalize(input));
    }
  });
});

describe('the decode first model', () => {
  it('decodes only the characters that change segment structure', () => {
    expect(decodeStructuralEscapes('%2e%2e%2fetc')).toBe('../etc');
    expect(decodeStructuralEscapes('%2E%2E%5Cetc')).toBe('..\\etc');
    expect(decodeStructuralEscapes('%41%42')).toBe('%41%42');
  });

  it('leaves a lone percent sign alone instead of throwing', () => {
    expect(() => decodeStructuralEscapes('100%')).not.toThrow();
    expect(decodeStructuralEscapes('100%')).toBe('100%');
  });

  it('turns an encoded traversal into a real one', () => {
    expect(decodeThenPosixNormalize('%2e%2e/a')).toBe('../a');
    expect(decodeThenPosixNormalize('..%2f..%2fetc')).toBe('../../etc');
  });
});

describe('the single pass strip, which is the sanitizer this repo exists for', () => {
  it('creates a parent reference out of a path that had none', () => {
    // Four dots and two slashes contain no dot segment at all. The regular
    // expression matches the middle three characters, and what is left is a real
    // traversal that the sanitizer then reports as clean.
    expect(stripParentRefs('....//')).toBe('../');
  });

  it('creates one in the middle of an ordinary path too', () => {
    expect(stripParentRefs('/tmp/....//x')).toBe('/tmp/../x');
  });

  it('leaves a trailing parent reference in place, because it has no slash', () => {
    expect(stripParentRefs('/a/b/..')).toBe('/a/b/..');
  });

  it('removes a genuine traversal, which is why it looks like it works', () => {
    expect(stripParentRefs('/uploads/../../etc/passwd')).toBe('/uploads/etc/passwd');
  });
});

describe('the loop until stable strip, which is the usual second attempt', () => {
  it('closes the manufacturing hole', () => {
    expect(stripToFixpoint('....//')).toBe('');
  });

  it('and opens a different one by deleting text that was never a dot segment', () => {
    expect(stripToFixpoint('/tmp/....//x')).toBe('/tmp/x');
  });
});

describe('the split and filter sanitizer', () => {
  it('deletes parent references instead of applying them', () => {
    expect(splitFilterJoin('public/../../etc/passwd')).toBe('public/etc/passwd');
  });

  it('reports a path inside the document root for a request that left it', () => {
    expect(splitFilterJoin('/uploads/../../etc/passwd')).toBe('/uploads/etc/passwd');
  });
});

describe('the model registry', () => {
  it('has a unique identifier for every model', () => {
    const ids = MODELS.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('puts the reference first', () => {
    expect(MODELS[0]?.id).toBe('rfc3986');
    expect(MODELS[0]?.role).toBe('reference');
  });

  it('defaults the panel to the faithful readings only', () => {
    expect([...DEFAULT_PANEL]).toEqual([
      'rfc3986',
      'posix-normalize',
      'win32-normalize',
      'decode-then-posix',
    ]);
  });

  it('gives every model a note explaining what it models', () => {
    for (const model of MODELS) {
      expect(model.note.length).toBeGreaterThan(20);
    }
  });

  it('returns undefined for a name it does not model', () => {
    expect(modelById('posix-normalize')?.role).toBe('panel');
    expect(modelById('nope' as never)).toBeUndefined();
  });
});
