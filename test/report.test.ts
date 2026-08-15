import { describe, expect, it } from 'vitest';
import {
  InvalidPathInputError,
  arbitrate,
  canonicalize,
  explain,
  explainGrammar,
  removeDotSegments,
} from '../src/index.js';

/**
 * Built at runtime rather than written as a literal. A NUL in a source file
 * survives most editors badly and shows up as an invisible byte in a diff.
 */
const NUL = String.fromCharCode(0);

describe('input that is not a path', () => {
  it('refuses a value that is not a string', () => {
    expect(() => canonicalize(undefined as never)).toThrow(InvalidPathInputError);
    expect(() => canonicalize(42 as never)).toThrow(/value of type number/);
    expect(() => canonicalize(null as never)).toThrow(/received null/);
    expect(() => canonicalize(['/a'] as never)).toThrow(/received an array/);
  });

  it('explains why coercion would be worse than throwing', () => {
    expect(() => canonicalize(undefined as never)).toThrow(/plausible looking path/);
  });

  it('refuses a path containing a NUL, naming the index', () => {
    expect(() => canonicalize(`/uploads/report.pdf${NUL}.png`)).toThrow(InvalidPathInputError);
    expect(() => canonicalize(`/a${NUL}b`)).toThrow(/NUL character at index 2/);
  });

  it('refuses the NUL before any normalizer sees the string', () => {
    // Every reading downstream would be a reading of a different path, so this
    // is not a divergence to report, it is an input to reject.
    expect(() => arbitrate(`/a/..${NUL}/b`)).toThrow(InvalidPathInputError);
  });

  it('accepts an empty string as a path, because a URI may have one', () => {
    expect(() => arbitrate('')).not.toThrow();
    expect(removeDotSegments('')).toBe('');
  });
});

describe('explain', () => {
  it('names every model and marks the ones that disagree', () => {
    const text = explain(arbitrate('/pages/2024/..'));
    expect(text).toContain('verdict: refused');
    expect(text).toContain('reason: panel-divergence');
    expect(text).toContain('rfc3986');
    expect(text).toContain('posix-normalize');
    expect(text).toContain('win32-normalize');
    expect(text).toContain('decode-then-posix');
    expect(text).toContain('strip-parent-refs');
  });

  it('shows the reading each model produced', () => {
    const text = explain(arbitrate('/pages/2024/..'));
    expect(text).toContain('"/pages/"');
    expect(text).toContain('"/pages"');
  });

  it('reports a unanimous path without inventing a complaint', () => {
    const text = explain(arbitrate('/a/b/../c'));
    expect(text).toContain('verdict: unanimous');
    expect(text).not.toContain('divergences:');
    expect(text).not.toContain('hazards:');
    expect(text).not.toContain('reason:');
  });

  it('reports the absorbed escape count when there is one', () => {
    expect(explain(arbitrate('/../a'))).toContain('absorbed escapes: 1');
  });

  it('lists the hazard that made a segment unarbitrable', () => {
    const text = explain(arbitrate('/tmp/....//x'));
    expect(text).toContain('hazards:');
    expect(text).toContain('dot-run');
  });

  it('produces one line per fact, so a log pipeline can read it', () => {
    const lines = explain(arbitrate('/a//b')).split('\n');
    expect(lines[0]).toBe('path: "/a//b"');
    expect(lines[1]).toBe('verdict: refused');
    expect(lines.every((line) => !line.includes('\r'))).toBe(true);
  });
});

describe('explainGrammar', () => {
  it('shows the case letter for every step', () => {
    const text = explainGrammar('/a/b/c/./../../g');
    expect(text).toContain('case E');
    expect(text).toContain('case B');
    expect(text).toContain('case C');
    expect(text).toContain('output: "/a/g"');
  });

  it('says out loud when a parent reference removed nothing', () => {
    const text = explainGrammar('/../a');
    expect(text).toContain('removed nothing, the output buffer was already empty');
    expect(text).toContain('absorbed escapes: 1');
  });

  it('shows why four dots and two slashes survive the grammar untouched', () => {
    const text = explainGrammar('....//');
    expect(text).toContain('case E');
    expect(text).not.toContain('case C');
    expect(text).toContain('output: "....//"');
  });

  it('handles a path with no steps at all', () => {
    expect(explainGrammar('')).toContain('output: ""');
  });
});
