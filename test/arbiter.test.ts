import { describe, expect, it } from 'vitest';
import {
  PathRefusedError,
  REFUSAL_REASONS,
  arbitrate,
  canonicalize,
  shapeOf,
} from '../src/index.js';
import { CORPUS } from './corpus.js';

function refusalOf(path: string, panel?: Parameters<typeof arbitrate>[1]): PathRefusedError {
  try {
    canonicalize(path, panel);
  } catch (error) {
    if (error instanceof PathRefusedError) return error;
    throw error;
  }
  throw new Error(`expected ${JSON.stringify(path)} to be refused, but it was accepted`);
}

describe('paths the panel agrees about', () => {
  it('returns an ordinary path unchanged', () => {
    expect(canonicalize('/a/b/c')).toBe('/a/b/c');
    expect(canonicalize('/static/js/app.js')).toBe('/static/js/app.js');
  });

  it('applies a parent reference that stays inside the base', () => {
    expect(canonicalize('/a/b/../c')).toBe('/a/c');
    expect(canonicalize('/a/../b')).toBe('/b');
  });

  it('applies a current directory reference', () => {
    expect(canonicalize('/a/./b')).toBe('/a/b');
    expect(canonicalize('/a/b/./')).toBe('/a/b/');
  });

  it('keeps the root', () => {
    expect(canonicalize('/')).toBe('/');
  });

  it('reports a unanimous verdict with no refusal attached', () => {
    const arbitration = arbitrate('/a/b/../c');
    expect(arbitration.verdict).toBe('unanimous');
    expect(arbitration.refusal).toBeNull();
    expect(arbitration.divergences).toHaveLength(0);
    expect(arbitration.distinctOutputs).toEqual(['/a/c']);
  });
});

describe('the manufactured traversal', () => {
  it('refuses four dots and two slashes, which contain no dot segment at all', () => {
    const error = refusalOf('....//');
    expect(error.reason).toBe('manufactured-traversal');
    expect(error.arbitration.reference).toBe('....//');
    const created = error.arbitration.divergences.find((d) => d.kind === 'manufactured-parent');
    expect(created?.model).toBe('strip-parent-refs');
    expect(created?.produced).toBe('../');
  });

  it('refuses it in the middle of an otherwise ordinary path', () => {
    const error = refusalOf('/tmp/....//x');
    expect(error.reason).toBe('manufactured-traversal');
    expect(error.arbitration.reference).toBe('/tmp/....//x');
  });

  it('refuses a percent encoded traversal, naming the decoding reading', () => {
    const error = refusalOf('%2e%2e/a');
    expect(error.reason).toBe('manufactured-traversal');
    const created = error.arbitration.divergences.find((d) => d.kind === 'manufactured-parent');
    expect(created?.model).toBe('decode-then-posix');
    expect(created?.produced).toBe('../a');
  });

  it('refuses even when the manufacturing model is outside the panel', () => {
    // A broken sanitizer that loses information is the caller's bug. One that
    // invents a traversal is an exploit against whoever runs it, so it refuses
    // whether or not the caller declared it.
    const error = refusalOf('....//', { panel: ['rfc3986'] });
    expect(error.reason).toBe('manufactured-traversal');
    expect(error.arbitration.panel).toEqual(['rfc3986']);
  });

  it('does not fire when a model merely fails to apply a parent reference', () => {
    // The split and filter sanitizer turns this into "/a/b/", losing the climb.
    // That is a bug in that sanitizer, not a manufactured traversal.
    const error = refusalOf('/a/b/..');
    expect(error.reason).not.toBe('manufactured-traversal');
  });
});

describe('the segment that cannot be arbitrated', () => {
  it('refuses a backslash, because the two platform modules disagree on segment count', () => {
    const error = refusalOf('a\\..\\b');
    expect(error.reason).toBe('unarbitrable-segment');
    expect(error.arbitration.hazards.map((h) => h.kind)).toContain('backslash');
  });

  it('refuses a run of three dots', () => {
    const error = refusalOf('...');
    expect(error.reason).toBe('unarbitrable-segment');
    expect(error.arbitration.hazards[0]?.kind).toBe('dot-run');
  });

  it('refuses a parent reference wearing a path parameter', () => {
    const error = refusalOf('/a/..;/b');
    expect(error.reason).toBe('unarbitrable-segment');
    expect(error.arbitration.hazards.map((h) => h.kind)).toContain('parent-prefix');
  });

  it('refuses a segment of dots and spaces that Windows would trim', () => {
    const error = refusalOf('.. /x');
    expect(error.reason).toBe('unarbitrable-segment');
    expect(error.arbitration.hazards.map((h) => h.kind)).toContain('windows-trailing-trim');
  });

  it('refuses an encoded separator', () => {
    const error = refusalOf('a%2f..%2fb');
    expect(error.arbitration.hazards.map((h) => h.kind)).toContain('encoded-separator');
  });

  it('accepts a name that merely starts with two dots', () => {
    expect(canonicalize('..bashrc')).toBe('..bashrc');
    expect(canonicalize('/etc/..-old/x')).toBe('/etc/..-old/x');
    expect(arbitrate('..bashrc').hazards).toHaveLength(0);
  });
});

describe('the escape the RFC absorbs', () => {
  it('refuses a climb above the root even though the result looks ordinary', () => {
    const error = refusalOf('/../a');
    expect(error.reason).toBe('absorbed-escape');
    expect(error.arbitration.reference).toBe('/a');
    expect(error.arbitration.absorbedEscapes).toBe(1);
  });

  it('refuses a climb out of an upload directory', () => {
    const error = refusalOf('/uploads/../../etc/passwd');
    expect(error.reason).toBe('absorbed-escape');
    expect(error.arbitration.reference).toBe('/etc/passwd');
  });

  it('refuses the relative form, whose result is identical to a harmless path', () => {
    expect(arbitrate('a/../b').reference).toBe(arbitrate('a/../../b').reference);
    expect(refusalOf('a/../../b').reason).toBe('absorbed-escape');
  });

  it('counts every absorbed reference in the message', () => {
    const error = refusalOf('/a/../../../b');
    expect(error.reason).toBe('absorbed-escape');
    expect(error.arbitration.absorbedEscapes).toBe(2);
    expect(error.message).toContain('2 parent');
  });

  it('does not fire for leading parent references, which case A discards outright', () => {
    // Case A removes a leading "../" without ever consulting the output buffer,
    // so a path made entirely of leading climbs absorbs nothing. It is still
    // refused, because the panel disagrees about what it means.
    const arbitration = arbitrate('../../../../../../etc/passwd');
    expect(arbitration.absorbedEscapes).toBe(0);
    expect(arbitration.reference).toBe('etc/passwd');
    expect(arbitration.refusal?.reason).toBe('panel-divergence');
  });
});

describe('the panel divergence', () => {
  it('refuses a trailing parent reference over the trailing slash', () => {
    const error = refusalOf('/pages/2024/..');
    expect(error.reason).toBe('panel-divergence');
    expect(error.arbitration.reference).toBe('/pages/');
    const divergence = error.arbitration.divergences.find((d) => d.model === 'posix-normalize');
    expect(divergence?.kind).toBe('trailing-slash');
    expect(divergence?.produced).toBe('/pages');
  });

  it('refuses a relative path whose pop empties the buffer, over rootedness', () => {
    const error = refusalOf('a/../b');
    expect(error.reason).toBe('panel-divergence');
    const divergence = error.arbitration.divergences.find((d) => d.model === 'posix-normalize');
    expect(divergence?.kind).toBe('rootedness');
    expect(divergence?.produced).toBe('b');
  });

  it('refuses a doubled separator over the segment count', () => {
    const error = refusalOf('/a//b');
    expect(error.reason).toBe('panel-divergence');
    const divergence = error.arbitration.divergences.find((d) => d.model === 'posix-normalize');
    expect(divergence?.kind).toBe('segment-count');
  });

  it('lists every distinct reading the panel produced', () => {
    const arbitration = arbitrate('/pages/2024/..');
    expect([...arbitration.distinctOutputs]).toEqual(['/pages', '/pages/']);
  });

  it('accepts the trailing parent reference when the whole stack is the RFC', () => {
    // The escape hatch, and the only honest one: if nothing else normalizes,
    // there is no second opinion to disagree with.
    expect(canonicalize('/pages/2024/..', { panel: ['rfc3986'] })).toBe('/pages/');
  });

  it('refuses a path the default panel accepts once a broken sanitizer joins it', () => {
    expect(canonicalize('/a/../b')).toBe('/b');
    const error = refusalOf('/a/../b', { panel: ['rfc3986', 'split-filter-join'] });
    expect(error.reason).toBe('panel-divergence');
    expect(error.arbitration.divergences[0]?.produced).toBe('/a/b');
  });

  it('always consults the reference, even when the caller leaves it out', () => {
    expect(arbitrate('/a/b/c', { panel: ['posix-normalize'] }).panel).toEqual([
      'rfc3986',
      'posix-normalize',
    ]);
  });

  it('rejects a panel naming a normalizer it does not model', () => {
    expect(() => arbitrate('/a', { panel: ['sanitize-path' as never] })).toThrow(RangeError);
    expect(() => arbitrate('/a', { panel: ['sanitize-path' as never] })).toThrow(
      /would silently be treated as agreeing/,
    );
  });
});

describe('the shape of the answer', () => {
  it('never returns a path containing a parent reference', () => {
    for (const path of CORPUS) {
      let result: string | null = null;
      try {
        result = canonicalize(path);
      } catch (error) {
        expect(error).toBeInstanceOf(PathRefusedError);
      }
      if (result !== null) expect(result.split('/')).not.toContain('..');
    }
  });

  it('never returns a result that differs from the RFC grammar', () => {
    for (const path of CORPUS) {
      const arbitration = arbitrate(path);
      if (arbitration.verdict !== 'unanimous') continue;
      expect(canonicalize(path)).toBe(arbitration.reference);
    }
  });

  it('reports every model on every path, including the ones outside the panel', () => {
    for (const path of CORPUS) {
      expect(arbitrate(path).readings).toHaveLength(7);
    }
  });

  it('does not throw for a path it refuses', () => {
    for (const path of CORPUS) {
      expect(() => arbitrate(path)).not.toThrow();
    }
  });

  it('carries the input and the arbitration on the error', () => {
    const error = refusalOf('....//');
    expect(error.name).toBe('PathRefusedError');
    expect(error.path).toBe('....//');
    expect(error.arbitration.input).toBe('....//');
    expect(error.arbitration.verdict).toBe('refused');
  });

  it('gives every refusal a message that says what to do about it', () => {
    for (const path of CORPUS) {
      const refusal = arbitrate(path).refusal;
      if (refusal === null) continue;
      expect(refusal.message).toContain('Refusing');
      expect(refusal.message.length).toBeGreaterThan(200);
      expect(REFUSAL_REASONS).toContain(refusal.reason);
    }
  });
});

describe('shapeOf', () => {
  it('separates the parts a comparison cares about', () => {
    expect(shapeOf('/a/b/')).toEqual({
      rendered: '/a/b/',
      absolute: true,
      trailingSlash: true,
      segments: ['a', 'b'],
      parentSegments: 0,
    });
  });

  it('does not call the root a trailing slash', () => {
    expect(shapeOf('/').trailingSlash).toBe(false);
  });

  it('counts parent references', () => {
    expect(shapeOf('../../a').parentSegments).toBe(2);
    expect(shapeOf('..a/..b').parentSegments).toBe(0);
  });
});
