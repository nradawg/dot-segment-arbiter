import { describe, expect, it } from 'vitest';
import { removeDotSegments, traceRemoveDotSegments } from '../src/index.js';
import { CORPUS } from './corpus.js';

describe('RFC 3986 section 5.2.4', () => {
  it('reproduces the worked example from the document', () => {
    expect(removeDotSegments('/a/b/c/./../../g')).toBe('/a/g');
  });

  it('reproduces the second worked example, where the pop lands mid path', () => {
    expect(removeDotSegments('mid/content=5/../6')).toBe('mid/6');
  });

  it('returns the empty string for the empty path', () => {
    expect(removeDotSegments('')).toBe('');
  });

  it('erases a bare current directory reference rather than returning a dot', () => {
    expect(removeDotSegments('.')).toBe('');
  });

  it('erases a bare parent reference rather than preserving it', () => {
    expect(removeDotSegments('..')).toBe('');
  });

  it('leaves the root alone', () => {
    expect(removeDotSegments('/')).toBe('/');
  });

  it('turns a trailing current directory reference into a trailing slash', () => {
    expect(removeDotSegments('/.')).toBe('/');
    expect(removeDotSegments('/a/b/.')).toBe('/a/b/');
  });

  it('turns a trailing parent reference into a trailing slash', () => {
    // This is the divergence that decides whether an origin serves the
    // directory listing or the file of the same name.
    expect(removeDotSegments('/a/b/..')).toBe('/a/');
    expect(removeDotSegments('/..')).toBe('/');
  });

  it('drops a leading relative prefix under case A', () => {
    expect(removeDotSegments('./a')).toBe('a');
    expect(removeDotSegments('../a')).toBe('a');
    expect(removeDotSegments('././././a')).toBe('a');
  });

  it('roots a relative path when the pop empties the output buffer', () => {
    // Case C replaces the prefix with a slash, and case E then moves that slash
    // into an output buffer with nothing in front of it.
    expect(removeDotSegments('a/../b')).toBe('/b');
    expect(removeDotSegments('a/b/../../c')).toBe('/c');
  });

  it('keeps an empty segment that a posix normalizer would collapse', () => {
    expect(removeDotSegments('/a//b')).toBe('/a//b');
    expect(removeDotSegments('//a//b')).toBe('//a//b');
  });

  it('treats a run of more than two dots as an ordinary segment', () => {
    expect(removeDotSegments('...')).toBe('...');
    expect(removeDotSegments('....//')).toBe('....//');
    expect(removeDotSegments('/tmp/....//x')).toBe('/tmp/....//x');
  });

  it('requires the parent reference to be a complete segment', () => {
    expect(removeDotSegments('/..a/b')).toBe('/..a/b');
    expect(removeDotSegments('/a/..b')).toBe('/a/..b');
    expect(removeDotSegments('..bashrc')).toBe('..bashrc');
  });

  it('does not treat a backslash as a separator', () => {
    expect(removeDotSegments('a\\..\\b')).toBe('a\\..\\b');
  });

  it('does not decode percent escapes', () => {
    expect(removeDotSegments('%2e%2e/a')).toBe('%2e%2e/a');
  });
});

describe('the step trace', () => {
  it('records the case letters in the order the document defines them', () => {
    const run = traceRemoveDotSegments('/a/b/c/./../../g');
    expect(run.steps.map((step) => step.step)).toEqual(['E', 'E', 'E', 'B', 'C', 'C', 'E']);
  });

  it('names the segment each pop removed', () => {
    const run = traceRemoveDotSegments('/a/b/c/./../../g');
    const removed = run.steps.filter((step) => step.popped !== null).map((step) => step.popped);
    expect(removed).toEqual(['/c', '/b']);
    expect(run.pops).toBe(2);
  });

  it('counts an escape that had nothing left to remove', () => {
    const run = traceRemoveDotSegments('/../a');
    expect(run.output).toBe('/a');
    expect(run.absorbedEscapes).toBe(1);
    expect(run.steps.some((step) => step.underflow)).toBe(true);
  });

  it('counts every absorbed escape, not just the first', () => {
    expect(traceRemoveDotSegments('/../../a').absorbedEscapes).toBe(2);
    expect(traceRemoveDotSegments('/a/b/../../../../c').absorbedEscapes).toBe(2);
  });

  it('reports no absorbed escape when every parent reference had a segment to remove', () => {
    expect(traceRemoveDotSegments('/a/../b').absorbedEscapes).toBe(0);
    expect(traceRemoveDotSegments('/a/b/c/./../../g').absorbedEscapes).toBe(0);
  });

  it('counts the relative climb that the output string hides', () => {
    // The output is "/b" either way. Only the counter tells you that one of
    // these two asked to leave the base and the other did not.
    expect(traceRemoveDotSegments('a/../b').absorbedEscapes).toBe(0);
    expect(traceRemoveDotSegments('a/../../b').absorbedEscapes).toBe(1);
    expect(removeDotSegments('a/../b')).toBe(removeDotSegments('a/../../b'));
  });

  it('replays the trace back into the output it reported', () => {
    for (const path of CORPUS) {
      const run = traceRemoveDotSegments(path);
      const last = run.steps[run.steps.length - 1];
      expect(last === undefined ? '' : last.outputAfter).toBe(run.output);
    }
  });
});

describe('properties of the grammar', () => {
  it('never emits a parent reference as a segment', () => {
    // This is the safety property the rest of the module rests on: the only
    // string this package will ever return is an RFC result, so no caller can
    // be handed a traversal even when the input is nothing but traversal.
    for (const path of CORPUS) {
      expect(removeDotSegments(path).split('/')).not.toContain('..');
    }
  });

  it('is idempotent', () => {
    for (const path of CORPUS) {
      const once = removeDotSegments(path);
      expect(removeDotSegments(once)).toBe(once);
    }
  });

  it('never returns more characters than it was given', () => {
    for (const path of CORPUS) {
      expect(removeDotSegments(path).length).toBeLessThanOrEqual(path.length);
    }
  });

  it('preserves an absolute path as absolute', () => {
    for (const path of CORPUS) {
      if (!path.startsWith('/')) continue;
      expect(removeDotSegments(path).startsWith('/')).toBe(true);
    }
  });

  it('handles a path built from many segments and many parent references', () => {
    const deep = `${'/x'.repeat(500)}${'/..'.repeat(500)}`;
    const run = traceRemoveDotSegments(deep);
    expect(run.output).toBe('/');
    expect(run.pops).toBe(500);
    expect(run.absorbedEscapes).toBe(0);
  });
});
